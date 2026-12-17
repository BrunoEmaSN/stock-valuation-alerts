import type { BacktestTrade } from './engine';

/** Mínimo de operaciones para tomar en serio un promedio (criterio de MEMORY.md). */
export const MIN_TRADES = 30;

export interface Summary {
  n: number;
  wins: number;
  winRate: number;
  /** promedios en R, netos de costos salvo que diga bruto */
  avgNetR: number;
  avgGrossR: number;
  /** error estándar del promedio neto: sd / √n (0 si n < 2) */
  seNetR: number;
  totalNetR: number;
  totalGrossR: number;
  avgWinR: number;
  avgLossR: number;
  /** ganancias netas / pérdidas netas (Infinity si no hay pérdidas; 0 si no hay operaciones) */
  profitFactor: number;
  /** peor caída de la curva de R neto acumulado, en R (valor positivo) */
  maxDrawdownR: number;
  maxLosingStreak: number;
  avgBars: number;
  avgCostR: number;
  enough: boolean;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

export function summarize(trades: readonly BacktestTrade[]): Summary {
  const n = trades.length;
  const net = trades.map((t) => t.netR);
  const wins = net.filter((x) => x > 0);
  const losses = net.filter((x) => x <= 0);
  const avg = n ? sum(net) / n : 0;
  const sd = n > 1 ? Math.sqrt(sum(net.map((x) => (x - avg) ** 2)) / (n - 1)) : 0;

  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  let streak = 0;
  let maxStreak = 0;
  for (const x of net) {
    equity += x;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
    streak = x <= 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const lossSum = -sum(losses);
  return {
    n,
    wins: wins.length,
    winRate: n ? wins.length / n : 0,
    avgNetR: avg,
    avgGrossR: n ? sum(trades.map((t) => t.grossR)) / n : 0,
    seNetR: n > 1 ? sd / Math.sqrt(n) : 0,
    totalNetR: sum(net),
    totalGrossR: sum(trades.map((t) => t.grossR)),
    avgWinR: wins.length ? sum(wins) / wins.length : 0,
    avgLossR: losses.length ? sum(losses) / losses.length : 0,
    profitFactor: n === 0 ? 0 : lossSum > 0 ? sum(wins) / lossSum : Number.POSITIVE_INFINITY,
    maxDrawdownR: maxDd,
    maxLosingStreak: maxStreak,
    avgBars: n ? sum(trades.map((t) => t.bars)) / n : 0,
    avgCostR: n ? sum(trades.map((t) => t.costR)) / n : 0,
    enough: n >= MIN_TRADES,
  };
}

/** Agrupa por una clave y resume cada grupo (orden de aparición). */
export function groupSummary(trades: readonly BacktestTrade[], key: (t: BacktestTrade) => string): Array<{ key: string; summary: Summary }> {
  const groups = new Map<string, BacktestTrade[]>();
  for (const t of trades) {
    const k = key(t);
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  return [...groups].map(([k, g]) => ({ key: k, summary: summarize(g) }));
}

/** Parte cronológica: operaciones con señal ANTES de `splitT` = en muestra; el resto = fuera de muestra. */
export function splitInOut(trades: readonly BacktestTrade[], splitT: number): { inSample: BacktestTrade[]; outSample: BacktestTrade[] } {
  return {
    inSample: trades.filter((t) => t.signalT < splitT),
    outSample: trades.filter((t) => t.signalT >= splitT),
  };
}
