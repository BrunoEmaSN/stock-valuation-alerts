import type { Candle } from '../types';

export interface Swing {
  /** vela del extremo */
  i: number;
  price: number;
  kind: 'high' | 'low';
  /** vela en la que se pudo confirmar (siempre > i): el algoritmo es online */
  confirmedAt: number;
}

/**
 * ZigZag por umbral de ATR. Un extremo se confirma recién cuando el precio revierte
 * `mult × ATR` desde él. Es online (cada swing depende solo de velas <= confirmedAt),
 * por lo que los swings de un prefijo de la serie son un prefijo de los de la serie completa.
 * La pata en curso nunca se devuelve (todavía no está confirmada).
 *
 * Simplificación conocida: al inicio de la serie, mientras no hay dirección, el primer
 * movimiento que supere el umbral fija la dirección.
 */
export function zigzag(candles: readonly Candle[], atrSeries: readonly number[], mult: number): Swing[] {
  const swings: Swing[] = [];
  const first = candles[0];
  if (!first) return swings;

  let dir: 0 | 1 | -1 = 0;
  let hi = { i: 0, p: first.h };
  let lo = { i: 0, p: first.l };
  let ext = { i: 0, p: 0 };

  for (let j = 1; j < candles.length; j++) {
    const c = candles[j] as Candle;
    const a = atrSeries[j] ?? Number.NaN;
    const th = Number.isFinite(a) ? mult * a : Number.NaN;

    if (dir === 0) {
      if (c.h > hi.p) hi = { i: j, p: c.h };
      if (c.l < lo.p) lo = { i: j, p: c.l };
      if (!Number.isFinite(th)) continue;
      if (c.h - lo.p >= th && lo.i < j) {
        swings.push({ i: lo.i, price: lo.p, kind: 'low', confirmedAt: j });
        dir = 1;
        ext = { i: hi.i > lo.i ? hi.i : j, p: hi.i > lo.i ? hi.p : c.h };
      } else if (hi.p - c.l >= th && hi.i < j) {
        swings.push({ i: hi.i, price: hi.p, kind: 'high', confirmedAt: j });
        dir = -1;
        ext = { i: lo.i > hi.i ? lo.i : j, p: lo.i > hi.i ? lo.p : c.l };
      }
      continue;
    }

    if (dir === 1) {
      if (c.h > ext.p) {
        ext = { i: j, p: c.h };
      } else if (Number.isFinite(th) && ext.p - c.l >= th) {
        swings.push({ i: ext.i, price: ext.p, kind: 'high', confirmedAt: j });
        dir = -1;
        ext = { i: j, p: c.l };
      }
    } else {
      if (c.l < ext.p) {
        ext = { i: j, p: c.l };
      } else if (Number.isFinite(th) && c.h - ext.p >= th) {
        swings.push({ i: ext.i, price: ext.p, kind: 'low', confirmedAt: j });
        dir = 1;
        ext = { i: j, p: c.h };
      }
    }
  }
  return swings;
}
