import type { Candle } from '../types';

export interface Pivot {
  /** índice de la vela en el array recibido */
  i: number;
  price: number;
  kind: 'high' | 'low';
}

/**
 * Pivotes confirmados: la vela i es pivote alto si su máximo supera al de las `side` velas
 * anteriores y es >= al de las `side` posteriores (y espejo para bajos).
 * SIN look-ahead: solo se reportan pivotes que ya tienen `side` velas a su derecha,
 * así que los últimos `side` índices nunca aparecen.
 */
export function pivots(candles: readonly Candle[], side: number): Pivot[] {
  const out: Pivot[] = [];
  const n = candles.length;
  for (let i = side; i <= n - 1 - side; i++) {
    const c = candles[i] as Candle;
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= side; k++) {
      const left = candles[i - k] as Candle;
      const right = candles[i + k] as Candle;
      if (!(c.h > left.h && c.h >= right.h)) isHigh = false;
      if (!(c.l < left.l && c.l <= right.l)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) out.push({ i, price: c.h, kind: 'high' });
    if (isLow) out.push({ i, price: c.l, kind: 'low' });
  }
  return out;
}
