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
