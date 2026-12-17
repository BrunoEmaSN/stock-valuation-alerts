import type { ValuationConfig } from '../config';
import { CASH, DEBT, EQUITY, TAGS, annualAt, fiscalYearEnds, instant, latestInstant, ttm, type FactsByTag } from './facts';

/** Qué múltiplo decide: P/E en empresas estables; EV/EBITDA en cíclicas o con impuestos erráticos (petroleras, mineras…). */
export type PrimaryMultiple = 'pe' | 'ev_ebitda';

/** Una acción de la lista que se sigue (archivo `config/valuation.json`). */
export interface WatchEntry {
  ticker: string;
  name: string;
  /** identificador de la empresa en la SEC */
  cik: string;
  primary: PrimaryMultiple;
  /** acciones ordinarias que representa una unidad cotizada (ADR); 1 para acciones comunes */
  sharesPerUnit: number;
  /** prima de riesgo sobre el bono de EE.UU. a 10 años para el crecimiento implícito (0.03 = 3 %) */
  riskPremium: number;
}

export interface PricePoint {
  /** ms UTC */
  t: number;
  close: number;
}

/**
 * Ficha compacta de una empresa: lo que el Worker necesita para valuarla cada día sin bajar balances (que pesan megas).
 * Se arma afuera del Worker (GitHub Actions o la máquina local) y se sube por un endpoint protegido.
 */
export interface ValuationSnapshot {
  v: 1;
  ticker: string;
  name: string;
  cik: string;
  primary: PrimaryMultiple;
  sharesPerUnit: number;
  riskPremium: number;
  /** cierre del último período informado y si las cifras son de los últimos 12 meses o del último año */
  periodEnd: string;
  basis: 'ttm' | 'annual';
  /** cifras en dólares (null = la empresa no informa ese concepto en XBRL) */
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  ebitda: number | null;
  fcf: number | null;
  debt: number | null;
  cash: number | null;
  equity: number | null;
  /** acciones ordinarias en circulación */
  shares: number;
  /** múltiplos a cada cierre de ejercicio (solo los válidos, > 0) */
  history: { year: number; pe: number | null; evEbitda: number | null }[];
  /** alertas de calidad de datos, en castellano, para mostrar tal cual */
  flags: string[];
  /** cuándo se armó (ms) */
  builtAt: number;
}

/** Último cierre con fecha <= `t` (sin mirar el futuro). Los precios vienen ascendentes. */
export function closeAtOrBefore(prices: readonly PricePoint[], t: number): number | undefined {
  let lo = 0;
  let hi = prices.length - 1;
  let found: number | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = prices[mid] as PricePoint;
    if (p.t <= t) {
      found = p.close;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

const pct = (x: number): string => `${Math.round(x * 100)} %`;
const endOfDay = (d: string): number => Date.parse(`${d}T23:59:59Z`);

/**
 * Arma la ficha. `prices` = cierres diarios de la unidad cotizada (ajustados por desdoblamientos, no por dividendos).
 * La historia usa el precio al cierre de cada ejercicio y las cifras de ese ejercicio tal como las informó el último
 * informe que las trae (incluye reexpresiones).
 */
export function buildSnapshot(entry: WatchEntry, facts: FactsByTag, prices: readonly PricePoint[], cfg: ValuationConfig, now: number): ValuationSnapshot {
  const flags: string[] = [];
  const ni = ttm(facts, TAGS.netIncome);
  const oi = ttm(facts, TAGS.operatingIncome);
  const da = ttm(facts, TAGS.da);
  const ocf = ttm(facts, TAGS.ocf);
  const capex = ttm(facts, TAGS.capex);
  const rev = ttm(facts, TAGS.revenue);
  const pretax = ttm(facts, TAGS.pretax);
  const tax = ttm(facts, TAGS.incomeTax);
  const sharesInfo = latestInstant(facts, TAGS.sharesOutstanding);
  if (!sharesInfo) throw new Error(`${entry.ticker}: la SEC no informa acciones en circulación`);

  const ref = ni ?? oi ?? rev;
  if (!ref) throw new Error(`${entry.ticker}: no hay ganancias ni ventas en XBRL`);
  const basis = ref.basis;
  if (basis === 'annual') flags.push(`Solo datos anuales (al ${ref.end}): esta empresa no publica trimestrales en XBRL, así que no hay "últimos 12 meses".`);

  const debt = instant(facts, DEBT);
  const cash = instant(facts, CASH);
  const equity = instant(facts, EQUITY);
  if (!debt) flags.push('No se encontró la deuda en XBRL: EV y EV/EBITDA no se calculan.');

  // Calidad de la ganancia neta
  if (ni && ni.value <= 0) flags.push('Ganancia neta negativa: el P/E no aplica.');
  if (pretax && tax && pretax.end === tax.end) {
    if (pretax.value > 0) {
      const rate = tax.value / pretax.value;
      if (rate < cfg.taxRateMin || rate > cfg.taxRateMax) {
        flags.push(`Tasa de impuesto atípica (${pct(rate)}): la ganancia neta puede estar distorsionada por cargos o beneficios únicos; mirá EV/EBITDA.`);
      }
    }
  }
  // Flujo operativo: ¿cambió mucho contra el año anterior? (pagos o cobros únicos, como el depósito al IRS de Coca-Cola)
  const ocfEnds = fiscalYearEnds(facts, TAGS.ocf);
  const lastFy = ocfEnds[ocfEnds.length - 1];
  const prevFy = ocfEnds[ocfEnds.length - 2];
  if (lastFy && prevFy) {
    const a = annualAt(facts, TAGS.ocf, lastFy);
    const b = annualAt(facts, TAGS.ocf, prevFy);
    if (a !== undefined && b !== undefined && b !== 0 && Math.abs(a / b - 1) >= cfg.ocfJump) {
      flags.push(`El flujo operativo del último ejercicio cambió ${pct(a / b - 1)} contra el anterior: revisá pagos o cobros únicos en el informe anual.`);
    }
  }
  if (sharesInfo.yearBefore && Math.abs(sharesInfo.value / sharesInfo.yearBefore - 1) >= cfg.sharesJump) {
    flags.push(
      `La cantidad de acciones cambió ${pct(sharesInfo.value / sharesInfo.yearBefore - 1)} en un año (¿desdoblamiento o emisión?): revisá cuántas acciones representa cada unidad cotizada (sharesPerUnit = ${entry.sharesPerUnit}).`,
    );
  }

  const ebitda = oi && da && oi.end === da.end ? oi.value + da.value : null;
  const fcf = ocf && capex && ocf.end === capex.end ? ocf.value - capex.value : null;

  // Historia: múltiplos al cierre de cada ejercicio
  const ends = fiscalYearEnds(facts, TAGS.eps).concat(fiscalYearEnds(facts, TAGS.operatingIncome));
  const uniqEnds = [...new Set(ends)].sort().slice(-cfg.historyYears);
  const history: ValuationSnapshot['history'] = [];
  for (const end of uniqEnds) {
    const price = closeAtOrBefore(prices, endOfDay(end));
    if (price === undefined) continue;
    const eps = annualAt(facts, TAGS.eps, end);
    const pe = eps !== undefined && eps > 0 ? price / (eps * entry.sharesPerUnit) : null;
    let evEbitda: number | null = null;
    const oiY = annualAt(facts, TAGS.operatingIncome, end);
    const daY = annualAt(facts, TAGS.da, end);
    const niY = annualAt(facts, TAGS.netIncome, end);
    const sharesY = annualAt(facts, TAGS.dilutedShares, end) ?? (niY !== undefined && eps ? niY / eps : undefined);
    const debtY = instant(facts, DEBT, end);
    const cashY = instant(facts, CASH, end);
    if (oiY !== undefined && daY !== undefined && sharesY && sharesY > 0 && debtY) {
      const e = oiY + daY;
      const ev = (price * sharesY) / entry.sharesPerUnit + debtY.value - (cashY?.value ?? 0);
      if (e > 0 && ev > 0) evEbitda = ev / e;
    }
    if (pe !== null || evEbitda !== null) history.push({ year: Number(end.slice(0, 4)), pe, evEbitda });
  }

  return {
    v: 1,
    ticker: entry.ticker,
    name: entry.name,
    cik: entry.cik,
    primary: entry.primary,
    sharesPerUnit: entry.sharesPerUnit,
    riskPremium: entry.riskPremium,
    periodEnd: ref.end,
    basis,
    revenue: rev?.value ?? null,
    operatingIncome: oi?.value ?? null,
    netIncome: ni?.value ?? null,
    ebitda,
    fcf,
    debt: debt?.value ?? null,
    cash: cash?.value ?? null,
    equity: equity?.value ?? null,
    shares: sharesInfo.value,
    history,
    flags,
    builtAt: now,
  };
}
