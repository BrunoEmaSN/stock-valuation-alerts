/**
 * Informes a pedido (spec §6.7). Para no delatar qué acción interesa, cada pedido regenera los informes de TODA la
 * lista; si el ticker pedido no está en la lista, se agrega con los valores por defecto.
 */
import type { ReportConfig, ValuationConfig } from '../core/config';
import { addDays } from '../core/dates';
import { buildInforme, defaultEntry, type Informe } from '../core/report';
import { evaluate, type Verdict } from '../core/valuation/evaluate';
import type { WatchEntry } from '../core/valuation/point';
import type { LeadershipProfile } from '../core/insiders';
import type { TickerDirectoryPort } from '../ports/sources';
import type { Sources } from './evaluate-all';
import { AllSourcesFailed, firstOk } from './fallback';
import { TICKER_RE } from './pedido';
import { gatherPeople, type PeopleDeps } from './people';

export { TICKER_RE };

export class UnknownTicker extends Error {
  constructor(readonly ticker: string) {
    super(`la SEC no conoce el ticker ${ticker}`);
    this.name = 'UnknownTicker';
  }
}

export interface InformesInput {
  list: readonly WatchEntry[];
  /** ticker pedido (opcional: sin pedido se regenera solo la lista) */
  requested?: string;
  /** false = solo el pedido (uso local); true = toda la lista más el pedido (GitHub, para no delatar el pedido) */
  wholeList: boolean;
  asOf: string;
  previous?: Readonly<Record<string, Verdict>>;
  sources: Sources;
  directory: TickerDirectoryPort;
  /** equipo directivo (spec §6.7); sin esto, el informe sale sin esa sección */
  people?: { deps: PeopleDeps; previousProfiles?: Readonly<Record<string, LeadershipProfile>> };
}

export interface InformesOutput {
  informes: Informe[];
  /** tickers cuyos balances no respondieron (sin balances no hay informe) */
  failed: { ticker: string; error: string }[];
  /** tickers sin precio (informe sin evaluación ni valor intrínseco) */
  withoutPrice: string[];
}

async function entriesFor(input: InformesInput, report: ReportConfig): Promise<{ entry: WatchEntry; inList: boolean }[]> {
  const listed = input.list.map((entry) => ({ entry, inList: true }));
  // la SEC y los precios escriben las clases con guion (BRK-B)
  const req = input.requested?.trim().toUpperCase().replace('.', '-');
  if (req === undefined || req === '') {
    if (!input.wholeList) throw new Error('sin ticker pedido y sin la lista completa: no hay nada que generar');
    return listed;
  }
  if (!TICKER_RE.test(req)) throw new Error(`ticker inválido: "${req}"`);
  const own = listed.find((x) => x.entry.ticker === req);
  let requested: { entry: WatchEntry; inList: boolean };
  if (own) requested = own;
  else {
    const found = await input.directory.lookup(req);
    if (!found) throw new UnknownTicker(req);
    requested = { entry: defaultEntry(req, found.cik, found.name, report), inList: false };
  }
  if (!input.wholeList) return [requested];
  return own ? listed : [...listed, requested];
}

export async function buildInformes(input: InformesInput, cfg: ValuationConfig, report: ReportConfig): Promise<InformesOutput> {
  const entries = await entriesFor(input, report);
  let rate: { value: number; source: string } | undefined;
  try {
    const r = await firstOk('bono a 10 años', input.sources.rates.map((s) => ({ name: s.name, run: () => s.tenYear(input.asOf) })));
    rate = { value: r.value.value, source: r.source };
  } catch (e) {
    if (!(e instanceof AllSourcesFailed)) throw e;
    // sin tasa: el valor intrínseco queda "sin valor (sin tasa)", las tablas igual se arman
  }
  const from = addDays(input.asOf, -Math.ceil((cfg.historyMonths + 2) * 31));
  const out: InformesOutput = { informes: [], failed: [], withoutPrice: [] };
  for (const { entry, inList } of entries) {
    const t = entry.ticker;
    let facts;
    try {
      facts = await firstOk(`balances de ${t}`, input.sources.fundamentals.map((s) => ({ name: s.name, run: () => s.companyFacts(entry.cik) })));
    } catch (e) {
      if (!(e instanceof AllSourcesFailed)) throw e;
      out.failed.push({ ticker: t, error: e.message });
      continue;
    }
    let prices;
    try {
      prices = await firstOk(`precios de ${t}`, input.sources.prices.map((s) => ({ name: s.name, run: () => s.history(t, from, input.asOf) })));
    } catch (e) {
      if (!(e instanceof AllSourcesFailed)) throw e;
      out.withoutPrice.push(t);
    }
    const prev = input.people?.previousProfiles?.[t];
    const people = input.people
      ? await gatherPeople({ ticker: t, name: entry.name, cik: entry.cik, asOf: input.asOf, ...(prev ? { previousProfile: prev } : {}) }, input.people.deps, report)
      : undefined;
    const evaluation = prices
      ? evaluate({ entry, facts: facts.value, prices: prices.value, riskFree: rate?.value ?? null, previous: input.previous?.[t], asOf: input.asOf }, cfg)
      : undefined;
    out.informes.push(
      buildInforme(
        {
          entry,
          inList,
          facts: facts.value,
          ...(evaluation ? { evaluation } : {}),
          asOf: input.asOf,
          sources: { facts: facts.source, ...(prices ? { prices: prices.source } : {}), ...(rate ? { rate: rate.source } : {}) },
          ...(people ? { people } : {}),
        },
        cfg,
        report,
      ),
    );
  }
  return out;
}
