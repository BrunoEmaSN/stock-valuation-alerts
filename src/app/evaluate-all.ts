import type { TickerResult } from '../core/alerts/decide';
import type { ValuationConfig } from '../core/config';
import { addDays } from '../core/dates';
import { evaluate, type Verdict } from '../core/valuation/evaluate';
import type { PlannedEntry } from '../core/watchlist';
import type { FundamentalsPort, PricesPort, RatePort } from '../ports/sources';
import { AllSourcesFailed, firstOk } from './fallback';

export interface Sources {
  fundamentals: readonly FundamentalsPort[];
  prices: readonly PricesPort[];
  rates: readonly RatePort[];
}

export interface TickerDiagnostics {
  ticker: string;
  /** fuentes usadas o el motivo de la falla (sin cifras: apto para registros) */
  facts?: string;
  prices?: string;
  error?: string;
}

export interface EvaluateAllOutput {
  results: TickerResult[];
  riskFree: { value: number; date: string; source: string } | null;
  diagnostics: TickerDiagnostics[];
}

/**
 * Baja balances y precios de cada acción (de a una: la SEC pide < 10 pedidos por segundo) y evalúa. Una acción cuyas
 * fuentes fallan queda como "no respondió" (no "sin datos") y no afecta a las demás (spec §9.4).
 */
export async function evaluateAll(entries: readonly PlannedEntry[], previous: Readonly<Record<string, Verdict>>, asOf: string, sources: Sources, cfg: ValuationConfig): Promise<EvaluateAllOutput> {
  let riskFree: EvaluateAllOutput['riskFree'] = null;
  try {
    const r = await firstOk('bono a 10 años', sources.rates.map((s) => ({ name: s.name, run: () => s.tenYear(asOf) })));
    riskFree = { ...r.value, source: r.source };
  } catch (e) {
    if (!(e instanceof AllSourcesFailed)) throw e;
    // sin tasa solo falta el crecimiento implícito (contexto que no decide): se sigue
  }

  // historia: 10 años de fines de mes más un margen para encontrar el cierre de cada mes
  const from = addDays(asOf, -Math.ceil((cfg.historyMonths + 2) * 31));
  const results: TickerResult[] = [];
  const diagnostics: TickerDiagnostics[] = [];
  for (const p of entries) {
    const t = p.entry.ticker;
    try {
      const facts = await firstOk(`balances de ${t}`, sources.fundamentals.map((s) => ({ name: s.name, run: () => s.companyFacts(p.entry.cik) })));
      const prices = await firstOk(`precios de ${t}`, sources.prices.map((s) => ({ name: s.name, run: () => s.history(t, from, asOf) })));
      const evaluation = evaluate({ entry: p.entry, facts: facts.value, prices: prices.value, riskFree: riskFree?.value ?? null, previous: previous[t], asOf }, cfg);
      results.push({ ticker: t, ok: true, evaluation });
      diagnostics.push({ ticker: t, facts: facts.source, prices: prices.source });
    } catch (e) {
      if (!(e instanceof AllSourcesFailed)) throw e;
      results.push({ ticker: t, ok: false });
      diagnostics.push({ ticker: t, error: e.message });
    }
  }
  return { results, riskFree, diagnostics };
}
