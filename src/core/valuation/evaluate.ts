import type { ValuationConfig } from '../config';
import type { ValuationSnapshot } from './snapshot';

export type Verdict = 'barata' | 'normal' | 'cara' | 'sin_datos';

export interface Multiples {
  marketCap: number;
  ev: number | null;
  pe: number | null;
  evEbitda: number | null;
  /** flujo de caja libre / capitalización */
  fcfYield: number | null;
  /** patrimonio contable: capitalización / patrimonio */
  pb: number | null;
}

export interface Evaluation {
  ticker: string;
  name: string;
  price: number;
  multiples: Multiples;
  /** múltiplo que decide y su valor actual */
  primary: ValuationSnapshot['primary'];
  current: number | null;
  /** fracción de los cierres de ejercicio con múltiplo <= al actual (0 = el más barato de su historia) */
  percentile: number | null;
  historyN: number;
  /** mediana histórica del múltiplo que decide */
  median: number | null;
  verdict: Verdict;
  /** motivo cuando no se puede opinar */
  reason?: string;
  /** crecimiento anual perpetuo que el precio da por hecho (null si el flujo libre es <= 0 o no hay tasa) */
  impliedGrowth: number | null;
  /** alertas de la ficha + las de hoy (p. ej. datos viejos) */
  flags: string[];
}

const pos = (x: number | null): number | null => (x !== null && Number.isFinite(x) && x > 0 ? x : null);

export function computeMultiples(s: ValuationSnapshot, price: number): Multiples {
  const marketCap = (price * s.shares) / s.sharesPerUnit;
  const ev = s.debt !== null ? marketCap + s.debt - (s.cash ?? 0) : null;
  return {
    marketCap,
    ev,
    pe: s.netIncome !== null && s.netIncome > 0 ? marketCap / s.netIncome : null,
    evEbitda: ev !== null && s.ebitda !== null && s.ebitda > 0 ? pos(ev / s.ebitda) : null,
    fcfYield: s.fcf !== null ? s.fcf / marketCap : null,
    pb: s.equity !== null && s.equity > 0 ? marketCap / s.equity : null,
  };
}

/** Fracción de valores <= x. */
export function percentileOf(values: readonly number[], x: number): number {
  return values.filter((v) => v <= x).length / values.length;
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? (s[(n - 1) / 2] as number) : ((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2;
}

/**
 * Categoría a partir del percentil. Con histéresis: para SALIR de "barata" o "cara" el percentil tiene que cruzar el umbral
 * más la banda, así un precio que ronda el umbral no genera avisos de ida y vuelta todos los días.
 */
export function classify(p: number, previous: Verdict | undefined, cfg: ValuationConfig): Exclude<Verdict, 'sin_datos'> {
  const h = cfg.hysteresis;
  if (previous === 'barata' && p <= cfg.cheapPercentile + h) return 'barata';
  if (previous === 'cara' && p >= cfg.expensivePercentile - h) return 'cara';
  if (p <= cfg.cheapPercentile) return 'barata';
  if (p >= cfg.expensivePercentile) return 'cara';
  return 'normal';
}

/**
 * Crecimiento perpetuo implícito (modelo de Gordon): precio = FCF·(1+g)/(r−g) ⇒ g = (r − y)/(1 + y), con y = FCF/capitalización
 * y r = bono a 10 años + prima de riesgo de la empresa. Responde "¿qué tiene que pasar para que este precio tenga sentido?".
 */
export function impliedGrowth(fcfYield: number | null, riskFree: number | null, premium: number): number | null {
  if (fcfYield === null || riskFree === null || fcfYield <= 0) return null;
  const r = riskFree + premium;
  return (r - fcfYield) / (1 + fcfYield);
}

const DAY = 86_400_000;

/**
 * Evalúa una ficha con el precio de hoy. `riskFree` = rendimiento del bono de EE.UU. a 10 años en fracción (0.0497) o null.
 * `previous` = categoría anterior (para la histéresis). Puro: el tiempo entra por `now`.
 */
export function evaluate(
  s: ValuationSnapshot,
  price: number,
  riskFree: number | null,
  previous: Verdict | undefined,
  cfg: ValuationConfig,
  now: number,
): Evaluation {
  const m = computeMultiples(s, price);
  const flags = [...s.flags];
  const ageDays = (now - Date.parse(`${s.periodEnd}T00:00:00Z`)) / DAY;
  const stale = s.basis === 'ttm' ? cfg.staleDaysTtm : cfg.staleDaysAnnual;
  if (ageDays > stale) flags.push(`Datos viejos: el último período informado cerró hace ${Math.round(ageDays)} días. Corré la actualización de fundamentales.`);

  const current = s.primary === 'pe' ? m.pe : m.evEbitda;
  const hist = s.history.map((h) => (s.primary === 'pe' ? h.pe : h.evEbitda)).filter((x): x is number => x !== null && x > 0);
  const base = {
    ticker: s.ticker,
    name: s.name,
    price,
    multiples: m,
    primary: s.primary,
    current,
    historyN: hist.length,
    median: hist.length ? median(hist) : null,
    impliedGrowth: impliedGrowth(m.fcfYield, riskFree, s.riskPremium),
    flags,
  };
  const label = s.primary === 'pe' ? 'P/E' : 'EV/EBITDA';
  if (current === null) return { ...base, percentile: null, verdict: 'sin_datos', reason: `${label} no calculable (ganancia o EBITDA <= 0, o falta la deuda)` };
  if (hist.length < cfg.minHistory) {
    return { ...base, percentile: null, verdict: 'sin_datos', reason: `historia insuficiente: ${hist.length} de ${cfg.minHistory} ejercicios con ${label} válido` };
  }
  const p = percentileOf(hist, current);
  return { ...base, percentile: p, verdict: classify(p, previous, cfg) };
}
