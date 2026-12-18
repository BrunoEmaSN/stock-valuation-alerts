/**
 * Evaluación de una acción (spec §3.1): múltiplo de hoy frente a su historia mensual de 10 años, cada mes armado igual
 * que hoy. Percentil con umbrales e histéresis, motivos de "sin datos" y alertas de calidad (spec §8). Puro.
 */
import { VALUATION_CONFIG_PREFIX, configVersion, type ValuationConfig } from '../config';
import { daysBetween, monthEndsBefore } from '../dates';
import { TAGS, lastTwoAnnual, latestInstant, ttm, type FactsByTag } from './facts';
import { intrinsicValue, type IntrinsicResult } from './intrinsic';
import { median } from './stats';
import { closeAtOrBefore, pointAt, type ExclusionReason, type Point, type PriceSeries, type WatchEntry } from './point';

export type Category = 'barata' | 'normal' | 'cara';
export type Verdict = Category | 'sin_datos';

export type NoDataReason =
  | { kind: 'no_price' }
  | { kind: 'current_not_computable'; cause: ExclusionReason }
  | { kind: 'short_history'; valid: number; min: number }
  | { kind: 'too_many_excluded'; excluded: number; window: number; maxFraction: number };

/** Indicios que se muestran, no se corrigen (spec §8). */
export type DataFlag =
  | { kind: 'annual_only'; periodEnd: string }
  | { kind: 'negative_income' }
  | { kind: 'tax_rate'; rate: number }
  | { kind: 'ocf_jump'; change: number }
  | { kind: 'shares_jump'; change: number }
  | { kind: 'stale'; days: number; limit: number }
  | { kind: 'missing_balance' };

export interface HistorySummary {
  window: number;
  valid: number;
  excluded: Readonly<Record<ExclusionReason, number>>;
  median: number | null;
}

export interface Evaluation {
  ticker: string;
  /** día evaluado (cierre del día hábil anterior a la corrida) */
  asOf: string;
  configVersion: string;
  primary: WatchEntry['primary'];
  verdict: Verdict;
  reason?: NoDataReason;
  /** fracción de los meses válidos con múltiplo <= al de hoy (0 = el más barato de su historia) */
  percentile: number | null;
  /** múltiplo principal de hoy */
  current: number | null;
  history: HistorySummary;
  /** precio y múltiplos de hoy (ausente si no hubo precio o cifras) */
  today?: Pick<Point, 'priceDate' | 'price' | 'marketCap' | 'ev' | 'pe' | 'evEbitda' | 'fcfYield' | 'pb'> & { basis: 'ttm' | 'annual'; periodEnd: string };
  /** crecimiento perpetuo implícito (null si el flujo libre es <= 0 o no hay tasa) */
  impliedGrowth: number | null;
  /**
   * Valor intrínseco y margen de seguridad (spec §3.4): solo contexto, no cambia `verdict`. Ausente si no hubo precio o
   * cifras de hoy (y en fichas anteriores a la v0.15 de la spec).
   */
  intrinsic?: IntrinsicResult;
  flags: DataFlag[];
}

export interface EvaluateInput {
  entry: WatchEntry;
  facts: FactsByTag;
  prices: PriceSeries;
  /** bono de EE.UU. a 10 años, en fracción (0.045), o null si ninguna fuente respondió */
  riskFree: number | null;
  /** última categoría guardada (para la histéresis) */
  previous?: Verdict;
  asOf: string;
}

/** Fracción de valores <= x. */
export function percentileOf(values: readonly number[], x: number): number {
  if (values.length === 0) throw new Error('percentil de una lista vacía');
  return values.filter((v) => v <= x).length / values.length;
}

export { median };

/**
 * Categoría por percentil. Histéresis: para SALIR de "barata" o "cara" el percentil tiene que cruzar el umbral más la
 * banda, así un precio que ronda el umbral no genera avisos de ida y vuelta.
 */
export function classify(p: number, previous: Verdict | undefined, cfg: ValuationConfig): Category {
  const h = cfg.hysteresis;
  if (previous === 'barata' && p <= cfg.cheapPercentile + h) return 'barata';
  if (previous === 'cara' && p >= cfg.expensivePercentile - h) return 'cara';
  if (p <= cfg.cheapPercentile) return 'barata';
  if (p >= cfg.expensivePercentile) return 'cara';
  return 'normal';
}

/**
 * Crecimiento perpetuo implícito (Gordon): precio = FCF·(1+g)/(r−g) ⇒ g = (r − y)/(1 + y), con y = FCF/capitalización y
 * r = bono a 10 años + prima de la empresa.
 */
export function impliedGrowth(fcfYield: number | null, riskFree: number | null, premium: number): number | null {
  if (fcfYield === null || riskFree === null || fcfYield <= 0) return null;
  return (riskFree + premium - fcfYield) / (1 + fcfYield);
}

/** Historia mensual: el múltiplo principal en cada fin de mes de la ventana, o el motivo por el que queda fuera. */
export function monthlyHistory(entry: WatchEntry, facts: FactsByTag, prices: PriceSeries, asOf: string, cfg: ValuationConfig): { values: number[]; summary: HistorySummary } {
  const excluded: Record<ExclusionReason, number> = { no_price: 0, no_facts: 0, non_positive: 0, missing_balance: 0 };
  const values: number[] = [];
  const months = monthEndsBefore(asOf, cfg.historyMonths);
  for (const m of months) {
    const price = closeAtOrBefore(prices.closes, m, cfg.maxPriceGapDays);
    if (!price) {
      excluded.no_price++;
      continue;
    }
    const r = pointAt(entry, facts, price, prices.splits, cfg);
    if (!r.ok) excluded[r.reason]++;
    else if (!r.point.primary.ok) excluded[r.point.primary.reason]++;
    else values.push(r.point.primary.value);
  }
  return { values, summary: { window: months.length, valid: values.length, excluded, median: values.length ? median(values) : null } };
}

/** Alertas de calidad de datos con las cifras conocidas hoy (spec §8). */
export function dataFlags(point: Point, asOf: string, cfg: ValuationConfig): DataFlag[] {
  const p = cfg.periods;
  const f = cfg.flags;
  const known = point.known;
  const out: DataFlag[] = [];
  const basis = point.ref.basis;
  if (basis === 'annual') out.push({ kind: 'annual_only', periodEnd: point.ref.end });
  if (point.netIncome && point.netIncome.value <= 0) out.push({ kind: 'negative_income' });
  const pretax = ttm(known, TAGS.pretax, p);
  const tax = ttm(known, TAGS.incomeTax, p);
  if (pretax && tax && pretax.end === tax.end && pretax.value > 0) {
    const rate = tax.value / pretax.value;
    if (rate < f.taxRateMin || rate > f.taxRateMax) out.push({ kind: 'tax_rate', rate });
  }
  const ocf = lastTwoAnnual(known, TAGS.ocf, p);
  if (ocf && ocf.prev.val !== 0) {
    const change = ocf.last.val / ocf.prev.val - 1;
    if (Math.abs(change) >= f.ocfJump) out.push({ kind: 'ocf_jump', change });
  }
  const shares = latestInstant(known, TAGS.sharesOutstanding, p);
  if (shares?.yearBefore) {
    const change = shares.value / shares.yearBefore - 1;
    if (Math.abs(change) >= f.sharesJump) out.push({ kind: 'shares_jump', change });
  }
  const days = daysBetween(point.ref.end, asOf);
  const limit = basis === 'ttm' ? f.staleDaysTtm : f.staleDaysAnnual;
  if (days > limit) out.push({ kind: 'stale', days, limit });
  if (point.ev === null) out.push({ kind: 'missing_balance' });
  return out;
}

export function evaluate(input: EvaluateInput, cfg: ValuationConfig): Evaluation {
  const { entry, facts, prices, riskFree, previous, asOf } = input;
  const { values, summary } = monthlyHistory(entry, facts, prices, asOf, cfg);
  const base = { ticker: entry.ticker, asOf, configVersion: configVersion(VALUATION_CONFIG_PREFIX, cfg), primary: entry.primary, history: summary };
  const noData = (reason: NoDataReason, extra: Partial<Evaluation> = {}): Evaluation => ({
    ...base,
    verdict: 'sin_datos',
    reason,
    percentile: null,
    current: null,
    impliedGrowth: null,
    flags: [],
    ...extra,
  });

  const price = closeAtOrBefore(prices.closes, asOf, cfg.maxPriceGapDays);
  if (!price) return noData({ kind: 'no_price' });
  const r = pointAt(entry, facts, price, prices.splits, cfg);
  if (!r.ok) return noData({ kind: 'current_not_computable', cause: r.reason });

  const pt = r.point;
  const primary = pt.primary;
  const today = {
    priceDate: pt.priceDate,
    price: pt.price,
    marketCap: pt.marketCap,
    ev: pt.ev,
    pe: pt.pe,
    evEbitda: pt.evEbitda,
    fcfYield: pt.fcfYield,
    pb: pt.pb,
    basis: pt.ref.basis,
    periodEnd: pt.ref.end,
  };
  const common = {
    today,
    flags: dataFlags(r.point, asOf, cfg),
    impliedGrowth: impliedGrowth(r.point.fcfYield, riskFree, entry.riskPremium),
    intrinsic: intrinsicValue({ known: pt.known, price: pt.price, marketCap: pt.marketCap, riskFree, riskPremium: entry.riskPremium }, cfg),
  };

  if (!primary.ok) return noData({ kind: 'current_not_computable', cause: primary.reason }, common);
  const excludedN = summary.window - summary.valid;
  if (excludedN > summary.window * cfg.maxExcludedFraction) {
    return noData({ kind: 'too_many_excluded', excluded: excludedN, window: summary.window, maxFraction: cfg.maxExcludedFraction }, { ...common, current: primary.value });
  }
  if (summary.valid < cfg.minValidMonths) {
    return noData({ kind: 'short_history', valid: summary.valid, min: cfg.minValidMonths }, { ...common, current: primary.value });
  }
  const percentile = percentileOf(values, primary.value);
  return { ...base, ...common, verdict: classify(percentile, previous, cfg), percentile, current: primary.value };
}
