import type { Candle, Side } from '../types';

/**
 * Extremo de las `n` velas que terminan ANTES de `end` (índice exclusivo): el máximo de los máximos o el mínimo de los mínimos.
 * `end` exclusivo = la vela que se está evaluando nunca entra en su propio canal (sin look-ahead).
 */
export function windowExtreme(candles: readonly Candle[], end: number, n: number, kind: 'high' | 'low'): number {
  let m = kind === 'high' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  for (let k = Math.max(0, end - n); k < end; k++) {
    const c = candles[k] as Candle;
    m = kind === 'high' ? Math.max(m, c.h) : Math.min(m, c.l);
  }
  return m;
}

/** Extremo que hay que superar A FAVOR del lado: long = máximo; short = mínimo. */
export function favorableLevel(candles: readonly Candle[], end: number, n: number, side: Side): number {
  return windowExtreme(candles, end, n, side === 'long' ? 'high' : 'low');
}

/** Extremo que invalida la posición: long = mínimo; short = máximo. */
export function adverseLevel(candles: readonly Candle[], end: number, n: number, side: Side): number {
  return windowExtreme(candles, end, n, side === 'long' ? 'low' : 'high');
}

/** ¿El cierre de la vela `i` rompe, ESTRICTAMENTE, el canal de `n` velas en el sentido favorable? */
export function breaksFavorable(candles: readonly Candle[], i: number, n: number, side: Side): boolean {
  if (i < n) return false;
  const c = (candles[i] as Candle).c;
  const lvl = favorableLevel(candles, i, n, side);
  return side === 'long' ? c > lvl : c < lvl;
}

/** ¿El cierre de la vela `i` rompe, ESTRICTAMENTE, el canal de `n` velas en el sentido adverso (salida)? */
export function breaksAdverse(candles: readonly Candle[], i: number, n: number, side: Side): boolean {
  if (i < n) return false;
  const c = (candles[i] as Candle).c;
  const lvl = adverseLevel(candles, i, n, side);
  return side === 'long' ? c < lvl : c > lvl;
}
