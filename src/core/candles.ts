import { TF_MS, type Candle, type Tf } from './types';

/** Descarta velas con valores no numéricos, deduplica por t y ordena ascendente. */
export function normalizeCandles(raw: Candle[]): Candle[] {
  const byT = new Map<number, Candle>();
  for (const c of raw) {
    if (![c.t, c.o, c.h, c.l, c.c, c.v].every(Number.isFinite)) continue;
    byT.set(c.t, c);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/** Deja solo velas cerradas a la hora `now` (ms UTC). */
export function onlyClosed(candles: Candle[], tf: Tf, now: number): Candle[] {
  const d = TF_MS[tf];
  return candles.filter((c) => c.t + d <= now);
}

/**
 * Cuántas velas (de un arreglo ascendente) están CERRADAS a la hora `now`.
 * Búsqueda binaria: sirve para armar la ventana de datos de un instante sin mirar el futuro.
 */
export function closedCount(candles: readonly Candle[], tf: Tf, now: number): number {
  const d = TF_MS[tf];
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((candles[mid] as Candle).t + d <= now) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface Gap {
  /** apertura de la última vela antes del hueco */
  after: number;
  /** velas que faltan */
  missing: number;
}

/** Huecos en una serie ascendente: cada salto mayor a una vela. */
export function findGaps(candles: readonly Candle[], tf: Tf): Gap[] {
  const d = TF_MS[tf];
  const gaps: Gap[] = [];
  for (let i = 1; i < candles.length; i++) {
    const step = (candles[i] as Candle).t - (candles[i - 1] as Candle).t;
    if (step > d) gaps.push({ after: (candles[i - 1] as Candle).t, missing: Math.round(step / d) - 1 });
  }
  return gaps;
}
