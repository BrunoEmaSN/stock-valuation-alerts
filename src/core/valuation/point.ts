/**
 * Los múltiplos de una empresa en UNA fecha, armados con el precio de cierre de ese día y las cifras presentadas antes de
 * ese día. Se usa igual para hoy y para cada fin de mes de la historia: por eso son comparables (spec §3.1.2).
 */
import type { ValuationConfig } from '../config';
import { daysBetween } from '../dates';
import { CASH, DEBT, EQUITY, TAGS, instant, knownBefore, latestInstant, ttm, type FactsByTag, type FlowValue } from './facts';

/** Qué múltiplo decide: P/E en empresas estables; EV/EBITDA en cíclicas o con impuestos erráticos. */
export type PrimaryMultiple = 'pe' | 'ev_ebitda';

/** Acciones ordinarias por unidad cotizada (ADR) desde una fecha; sin `since` = desde siempre. */
export interface SharesPerUnitStep {
  since?: string;
  value: number;
}

/** Una acción de la lista de seguimiento (spec §7). */
export interface WatchEntry {
  ticker: string;
  name: string;
  /** identificador de la empresa en la SEC */
  cik: string;
  primary: PrimaryMultiple;
  /**
   * Acciones ordinarias por unidad cotizada: un número (1 para acciones comunes) o los escalones ascendentes si cambió
   * (p. ej. un ADR cuyo ratio cambió con un desdoblamiento de las ordinarias).
   */
  sharesPerUnit: number | readonly SharesPerUnitStep[];
  /** prima de riesgo sobre el bono de EE.UU. a 10 años, para el crecimiento implícito (0.03 = 3 %) */
  riskPremium: number;
}

export interface Close {
  date: string;
  close: number;
}

/** Desdoblamiento de la unidad cotizada: desde `date` (inclusive) cada unidad vieja vale `ratio` nuevas (4 = 4:1). */
export interface Split {
  date: string;
  ratio: number;
}

/**
 * Precios de la unidad cotizada. `closes` ascendentes, ajustados SOLO por los desdoblamientos de `splits` (nunca por
 * dividendos, spec §4.1): todos en la base de unidades posterior al último desdoblamiento listado.
 */
export interface PriceSeries {
  closes: readonly Close[];
  splits: readonly Split[];
}

/** Último cierre con fecha <= `date`, si no está a más de `maxGapDays` (sin mirar el futuro). */
export function closeAtOrBefore(closes: readonly Close[], date: string, maxGapDays: number): Close | undefined {
  let lo = 0;
  let hi = closes.length - 1;
  let found: Close | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = closes[mid] as Close;
    if (c.date <= date) {
      found = c;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found && daysBetween(found.date, date) <= maxGapDays ? found : undefined;
}

export function sharesPerUnitAt(entry: WatchEntry, date: string): number {
  const spu = entry.sharesPerUnit;
  if (typeof spu === 'number') return spu;
  let v: number | undefined;
  for (const s of spu) if (s.since === undefined || s.since <= date) v = s.value;
  if (v === undefined) throw new Error(`${entry.ticker}: sharesPerUnit no cubre la fecha ${date}`);
  return v;
}

/** Producto de los desdoblamientos posteriores a `date`: lleva una cantidad de esa fecha a la base actual de precios. */
export function splitFactorAfter(splits: readonly Split[], date: string): number {
  return splits.filter((s) => s.date > date).reduce((f, s) => f * s.ratio, 1);
}

/** Por qué un mes no entra en la historia (spec §3.1.3). */
export type ExclusionReason = 'no_price' | 'no_facts' | 'non_positive' | 'missing_balance';

export interface Point {
  /** fecha del cierre usado */
  priceDate: string;
  price: number;
  marketCap: number;
  ev: number | null;
  pe: number | null;
  evEbitda: number | null;
  /** flujo de caja libre / capitalización */
  fcfYield: number | null;
  /** capitalización / patrimonio */
  pb: number | null;
  /** valor del múltiplo principal, o el motivo por el que no se puede calcular */
  primary: { ok: true; value: number } | { ok: false; reason: ExclusionReason };
  /** cifra de referencia (ganancia o resultado operativo) para la base y la antigüedad de los datos */
  ref: FlowValue;
  netIncome: FlowValue | undefined;
  /** cifras ya filtradas por fecha de presentación (para las alertas de calidad) */
  known: FactsByTag;
}

export type PointResult = { ok: true; point: Point } | { ok: false; reason: ExclusionReason };

/**
 * Múltiplos a la fecha de `price.date`. La capitalización se arma en la base de unidades actual:
 * unidades = acciones ordinarias informadas / acciones por unidad a esa fecha × desdoblamientos posteriores.
 */
export function pointAt(entry: WatchEntry, facts: FactsByTag, price: Close, splits: readonly Split[], cfg: ValuationConfig): PointResult {
  const p = cfg.periods;
  const known = knownBefore(facts, price.date);
  const ni = ttm(known, TAGS.netIncome, p);
  const oi = ttm(known, TAGS.operatingIncome, p);
  const ref = ni ?? oi;
  const shares = latestInstant(known, TAGS.sharesOutstanding, p);
  if (!ref || !shares || shares.value <= 0) return { ok: false, reason: 'no_facts' };

  const units = (shares.value / sharesPerUnitAt(entry, shares.end)) * splitFactorAfter(splits, shares.end);
  const marketCap = price.close * units;
  const debt = instant(known, DEBT);
  const cash = instant(known, CASH);
  const equity = instant(known, EQUITY);
  const ev = debt && cash ? marketCap + debt.value - cash.value : null;
  const da = ttm(known, TAGS.da, p);
  const ebitda = oi && da && oi.end === da.end ? oi.value + da.value : null;
  const ocf = ttm(known, TAGS.ocf, p);
  const capex = ttm(known, TAGS.capex, p);
  const fcf = ocf && capex && ocf.end === capex.end ? ocf.value - capex.value : null;

  const pe = ni && ni.value > 0 ? marketCap / ni.value : null;
  const evEbitda = ev !== null && ev > 0 && ebitda !== null && ebitda > 0 ? ev / ebitda : null;

  let primary: Point['primary'];
  if (entry.primary === 'pe') {
    primary = pe !== null ? { ok: true, value: pe } : { ok: false, reason: ni ? 'non_positive' : 'no_facts' };
  } else if (evEbitda !== null) {
    primary = { ok: true, value: evEbitda };
  } else if (ev === null) {
    primary = { ok: false, reason: 'missing_balance' };
  } else {
    primary = { ok: false, reason: ebitda === null ? 'no_facts' : 'non_positive' };
  }

  return {
    ok: true,
    point: {
      priceDate: price.date,
      price: price.close,
      marketCap,
      ev,
      pe,
      evEbitda,
      fcfYield: fcf !== null ? fcf / marketCap : null,
      pb: equity && equity.value > 0 ? marketCap / equity.value : null,
      primary,
      ref,
      netIncome: ni,
      known,
    },
  };
}
