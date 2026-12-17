import type { Candle } from '../types';

/** Rango verdadero de la vela i (i >= 1). */
export function trueRange(c: Candle, prevClose: number): number {
  return Math.max(c.h - c.l, Math.abs(c.h - prevClose), Math.abs(c.l - prevClose));
}

/**
 * ATR de Wilder. Mismo largo que la entrada; NaN hasta el índice `period`
 * (hacen falta `period` rangos verdaderos, o sea period + 1 velas).
 */
export function atr(candles: readonly Candle[], period: number): number[] {
  const out = new Array<number>(candles.length).fill(Number.NaN);
  if (period < 1 || candles.length <= period) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    sum += trueRange(candles[i] as Candle, (candles[i - 1] as Candle).c);
  }
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < candles.length; i++) {
    const tr = trueRange(candles[i] as Candle, (candles[i - 1] as Candle).c);
    prev = (prev * (period - 1) + tr) / period;
    out[i] = prev;
  }
  return out;
}
