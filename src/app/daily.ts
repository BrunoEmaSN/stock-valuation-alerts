/**
 * Corrida diaria (spec §5): lee el estado, decide si trabaja, evalúa, manda los mensajes y guarda el estado. El estado
 * se guarda solo después de mandar todo: si un envío falla, la corrida falla y el segundo disparo reintenta (puede
 * repetir un mensaje, pero nunca pierde un aviso).
 */
import { decide, runClock, shouldRun, type RunMode, type RunState } from '../core/alerts/decide';
import type { AlertsConfig, ValuationConfig } from '../core/config';
import type { WatchEntry } from '../core/valuation/point';
import { planWatchlist } from '../core/watchlist';
import type { NotifierPort } from '../ports/notify';
import type { Ficha, Fichas } from '../adapters/state/schemas';
import { evaluateAll, type Sources } from './evaluate-all';

export interface StateStore {
  load(): Promise<RunState | null>;
  loadFichas(): Promise<Fichas | null>;
  save(state: RunState, fichas: Fichas): Promise<void>;
}

export interface DailyDeps {
  now: number;
  mode: RunMode;
  list: readonly WatchEntry[];
  portfolio: readonly string[];
  store: StateStore;
  notifier: NotifierPort;
  sources: Sources;
  valuation: ValuationConfig;
  alerts: AlertsConfig;
}

/** Resumen apto para los registros públicos de Actions: solo conteos, sin tickers, cifras ni categorías. */
export type DailyOutcome =
  | { status: 'skipped' }
  | {
      status: 'done';
      asOf: string;
      total: number;
      evaluated: number;
      messages: number;
      configError: boolean;
      /** cuántos precios dio cada fuente (para vigilar a Yahoo sin nombrar acciones) */
      priceSources: Record<string, number>;
    };

export async function runDaily(d: DailyDeps): Promise<DailyOutcome> {
  const state = await d.store.load();
  const clock = runClock(d.now, d.alerts);
  if (!shouldRun(state?.public ?? null, clock, d.mode)) return { status: 'skipped' };

  const plan = planWatchlist(d.list, d.portfolio, d.alerts);
  const evaluated = plan.ok ? await evaluateAll(plan.entries, state?.public.verdicts ?? {}, clock.asOf, d.sources, d.valuation) : undefined;
  const out = decide({ state, mode: d.mode, clock, plan, results: evaluated?.results ?? [] }, { alerts: d.alerts, cheapPercentile: d.valuation.cheapPercentile });

  // Botones: se anotan los mensajes nuevos y se olvidan los viejos (ya no hay nada que quitar).
  const keepMs = d.alerts.buttonStateKeepHours * 3_600_000;
  const buttonMessages = (out.state.private.buttonMessages ?? []).filter((b) => d.now - b.sentAt < keepMs);
  for (const m of out.messages) {
    for (const c of m.chunks) {
      const { messageId } = await d.notifier.send(c.text, { ...(c.buttons ? { buttons: c.buttons } : {}), ...(m.silent ? { silent: true } : {}) });
      if (c.buttons) buttonMessages.push({ messageId, sentAt: d.now });
    }
  }

  // Fichas: la evaluación de hoy; las acciones que no respondieron conservan la anterior. Solo las de la lista.
  const prev = await d.store.loadFichas();
  const stocks: Record<string, Ficha> = {};
  for (const e of d.list) {
    const r = evaluated?.results.find((x) => x.ticker === e.ticker);
    const diag = evaluated?.diagnostics.find((x) => x.ticker === e.ticker);
    if (r?.ok) {
      stocks[e.ticker] = {
        entry: { ticker: e.ticker, name: e.name, primary: e.primary },
        evaluation: r.evaluation,
        ...(diag?.facts && diag.prices ? { sources: { facts: diag.facts, prices: diag.prices } } : {}),
      };
    }
    else {
      const old = prev?.stocks[e.ticker];
      if (old) stocks[e.ticker] = old;
    }
  }
  const rate = out.evaluated ? (evaluated?.riskFree ? { source: evaluated.riskFree.source, date: evaluated.riskFree.date } : undefined) : prev?.rate;
  const fichas: Fichas = { v: 1, asOf: out.evaluated ? clock.asOf : (prev?.asOf ?? clock.asOf), ...(rate ? { rate } : {}), stocks };

  const priceSources: Record<string, number> = {};
  for (const x of evaluated?.diagnostics ?? []) if (x.prices) priceSources[x.prices] = (priceSources[x.prices] ?? 0) + 1;

  await d.store.save({ public: out.state.public, private: { ...out.state.private, buttonMessages } }, fichas);
  return {
    status: 'done',
    asOf: clock.asOf,
    total: d.list.length,
    evaluated: evaluated?.results.filter((r) => r.ok).length ?? 0,
    messages: out.messages.length,
    configError: !plan.ok,
    priceSources,
  };
}

/**
 * Modo de la corrida según el evento de GitHub: el cron (`schedule`) y el respaldo del Worker (`workflow_dispatch` con
 * `programada=true`, spec §12.3) son programados; "Run workflow" a mano es `manual` (manda el resumen completo).
 */
export function runModeFromEnv(eventName: string | undefined, programada: string | undefined): RunMode {
  return eventName === 'workflow_dispatch' && programada?.trim() !== 'true' ? 'manual' : 'scheduled';
}
