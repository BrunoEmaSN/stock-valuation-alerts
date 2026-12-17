import type { SeriesStrategy } from './series';
import type { Candle } from '../types';

/** Promedio de `n` velas que terminan en `i` (inclusive) de volumen en base × cierre, en USDT. NaN si no hay `n` velas. */
export function trailingTurnoverUsd(candles: readonly Candle[], i: number, n: number): number {
  if (i + 1 < n || n <= 0) return Number.NaN;
  let sum = 0;
  for (let k = i - n + 1; k <= i; k++) {
    const c = candles[k] as Candle;
    sum += c.v * c.c;
  }
  return sum / n;
}

/**
 * Compuerta de liquidez CAUSAL: solo deja pasar la señal si el turnover promedio de las últimas `days` velas (incluida la de la
 * señal, ya cerrada) es ≥ `minUsd`. Con menos historia que `days` no pasa. No mira nada posterior a la vela `i`.
 */
export function withLiquidityGate(strategy: SeriesStrategy, minUsd: number, days: number): SeriesStrategy {
  return (i, aux) => {
    const t = trailingTurnoverUsd(aux.candles, i, days);
    if (!(t >= minUsd)) return undefined;
    return strategy(i, aux);
  };
}

export interface LifeSpan {
  launchMs: number;
  /** 0 = sigue operando */
  deliveryMs: number;
}

/** Días de vida del contrato dentro de [fromMs, toMs]. */
export function lifeDaysIn(s: LifeSpan, fromMs: number, toMs: number): number {
  const a = Math.max(s.launchMs, fromMs);
  const b = Math.min(s.deliveryMs > 0 ? s.deliveryMs : toMs, toMs);
  return Math.max(0, (b - a) / 86_400_000);
}
