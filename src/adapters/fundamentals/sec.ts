import { z } from 'zod';
import type { Fact, FactsByTag } from '../../core/valuation/facts';
import { ProviderError } from '../../ports/errors';
import type { FundamentalsPort, TickerDirectoryPort } from '../../ports/sources';
import { getJson, type FetchFn } from '../http';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const factSchema = z.object({
  start: date.optional(),
  end: date,
  val: z.number().finite(),
  form: z.string().min(1),
  filed: date,
});
const companyFactsSchema = z.object({
  cik: z.union([z.number(), z.string()]),
  facts: z.record(z.string(), z.record(z.string(), z.object({ units: z.record(z.string(), z.array(z.unknown())) }))),
});

/** Taxonomías y unidades que se usan. Solo dólares: los balances en otra moneda no se mezclan con precios en dólares. */
const TAXONOMIES = new Set(['us-gaap', 'ifrs-full', 'dei']);
const UNITS = new Set(['USD', 'shares']);

export const padCik = (cik: string): string => {
  if (!/^\d{1,10}$/.test(cik)) throw new ProviderError('sec', 'unsupported', `CIK inválido: "${cik}"`);
  return cik.padStart(10, '0');
};

/**
 * Normaliza la respuesta de `companyfacts`: junta us-gaap, ifrs-full y dei en un mapa `concepto -> hechos`, solo con
 * unidades USD y acciones. Cada hecho se valida con zod; uno inválido es un error explícito (no se descarta en silencio).
 */
export function normalizeCompanyFacts(raw: unknown): FactsByTag {
  const parsed = companyFactsSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError('sec', 'parse', `companyfacts con forma inesperada: ${parsed.error.issues[0]?.message ?? ''}`);
  const out: Record<string, Fact[]> = {};
  for (const [tax, concepts] of Object.entries(parsed.data.facts)) {
    if (!TAXONOMIES.has(tax)) continue;
    for (const [concept, { units }] of Object.entries(concepts)) {
      for (const [unit, facts] of Object.entries(units)) {
        if (!UNITS.has(unit)) continue;
        for (const f of facts) {
          const r = factSchema.safeParse(f);
          if (!r.success) throw new ProviderError('sec', 'parse', `hecho inválido en ${tax}:${concept}: ${r.error.issues[0]?.message ?? ''}`);
          const { start, ...rest } = r.data;
          (out[concept] ??= []).push(start ? { start, ...rest } : rest);
        }
      }
    }
  }
  return out;
}

export interface SecOpts {
  /** "Nombre email": lo exige la SEC. Nunca se loguea. */
  userAgent: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/** SEC EDGAR `companyfacts` (oficial, sin clave). Pide < 10 pedidos por segundo: el que llama va de a uno. */
export class SecFundamentals implements FundamentalsPort {
  readonly name = 'sec';
  private readonly userAgent: string;
  constructor(private readonly opts: SecOpts) {
    this.userAgent = opts.userAgent.trim();
    if (!this.userAgent) throw new ProviderError('sec', 'unsupported', 'falta SEC_USER_AGENT ("Nombre email")');
  }

  async companyFacts(cik: string): Promise<FactsByTag> {
    const url = `https://data.sec.gov/api/xbrl/companyfacts/CIK${padCik(cik)}.json`;
    const raw = await getJson('sec', url, {
      headers: { 'user-agent': this.userAgent },
      timeoutMs: this.opts.timeoutMs ?? 30_000,
      ...(this.opts.fetchFn ? { fetchFn: this.opts.fetchFn } : {}),
    });
    return normalizeCompanyFacts(raw);
  }
}

const tickersSchema = z.record(z.string(), z.object({ cik_str: z.number().int().positive(), ticker: z.string().min(1), title: z.string() }));

/** Normaliza `company_tickers.json` de la SEC a un mapa TICKER → empresa. Un registro inválido es error explícito. */
export function normalizeTickers(raw: unknown): Map<string, { cik: string; name: string }> {
  const r = tickersSchema.safeParse(raw);
  if (!r.success) throw new ProviderError('sec', 'parse', `company_tickers con forma inesperada: ${r.error.issues[0]?.message ?? ''}`);
  const out = new Map<string, { cik: string; name: string }>();
  for (const x of Object.values(r.data)) {
    const t = x.ticker.toUpperCase();
    // si un ticker aparece dos veces gana el primero (el listado viene ordenado por tamaño)
    if (!out.has(t)) out.set(t, { cik: String(x.cik_str), name: x.title });
  }
  return out;
}

/** Listado oficial de tickers de la SEC (`company_tickers.json`, ~800 KB). Se baja una vez por instancia. */
export class SecTickers implements TickerDirectoryPort {
  readonly name = 'sec';
  private readonly userAgent: string;
  private cache: Promise<Map<string, { cik: string; name: string }>> | undefined;
  constructor(private readonly opts: SecOpts) {
    this.userAgent = opts.userAgent.trim();
    if (!this.userAgent) throw new ProviderError('sec', 'unsupported', 'falta SEC_USER_AGENT ("Nombre email")');
  }

  async lookup(ticker: string): Promise<{ cik: string; name: string } | undefined> {
    this.cache ??= getJson('sec', 'https://www.sec.gov/files/company_tickers.json', {
      headers: { 'user-agent': this.userAgent },
      timeoutMs: this.opts.timeoutMs ?? 30_000,
      ...(this.opts.fetchFn ? { fetchFn: this.opts.fetchFn } : {}),
    }).then(normalizeTickers);
    // la SEC escribe las clases con guion (BRK-B); se acepta también el punto (BRK.B)
    return (await this.cache).get(ticker.toUpperCase().replace('.', '-'));
  }
}
