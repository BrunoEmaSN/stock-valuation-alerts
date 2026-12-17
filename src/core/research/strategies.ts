import { ema } from '../indicators/ma';
import type { Candle, Side } from '../types';
import type { SeriesAux, SeriesSignal, SeriesStrategy } from './series';

/** Número pseudoaleatorio en [0,1) que depende SOLO de (semilla, entero): determinístico y sin estado. */
export function prng(seed: number, k: number): number {
  let h = (seed ^ Math.imul(k | 0, 0x9e3779b1) ^ Math.imul((k / 4294967296) | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export type RandomMode = 'random' | 'aligned' | 'counter';

/**
 * Entradas al azar (con probabilidad `p` por vela) y stop de `stopAtr` × ATR.
 *  - random: lado al azar.
 *  - aligned: a favor de la dirección `aux.dir` (no entra si no hay dirección).
 *  - counter: en contra de esa dirección.
 * Con la misma semilla los tres modos entran en las MISMAS velas: la diferencia entre ellos es solo el lado.
 */
export function randomStrategy(o: { p: number; stopAtr: number; seed: number; mode: RandomMode }): SeriesStrategy {
  return (i, aux) => {
    const c = aux.candles[i] as Candle;
    if (prng(o.seed, c.t) >= o.p) return undefined;
    const a = aux.atr[i] ?? Number.NaN;
    if (!Number.isFinite(a) || a <= 0) return undefined;
    const coin: Side = prng(o.seed + 1, c.t) < 0.5 ? 'long' : 'short';
    let side: Side;
    if (o.mode === 'random') side = coin;
    else {
      const d = aux.dir?.[i];
      if (!d) return undefined;
      side = o.mode === 'aligned' ? d : d === 'long' ? 'short' : 'long';
    }
    return { side, stopDist: o.stopAtr * a };
  };
}

export interface TrendRule {
  strategy: SeriesStrategy;
  exitRule: (i: number, side: Side) => string | undefined;
}

/**
 * Ruptura de canal de Donchian (sistema de las "tortugas"): entra cuando el cierre supera el máximo (o rompe el mínimo)
 * de las `entry` velas ANTERIORES; sale cuando el cierre rompe el mínimo (o máximo) de las `exit` velas anteriores.
 * Stop inicial a `stopAtr` × ATR. Parámetros por convención, no ajustados.
 */
export function donchian(candles: readonly Candle[], o: { entry: number; exit: number; stopAtr: number; longOnly?: boolean }): TrendRule {
  const hi = (i: number, n: number) => {
    let m = Number.NEGATIVE_INFINITY;
    for (let k = i - n; k < i; k++) m = Math.max(m, (candles[k] as Candle).h);
    return m;
  };
  const lo = (i: number, n: number) => {
    let m = Number.POSITIVE_INFINITY;
    for (let k = i - n; k < i; k++) m = Math.min(m, (candles[k] as Candle).l);
    return m;
  };
  return {
    strategy: (i, aux: SeriesAux): SeriesSignal | undefined => {
      if (i < o.entry) return undefined;
      const a = aux.atr[i] ?? Number.NaN;
      if (!Number.isFinite(a) || a <= 0) return undefined;
      const c = (candles[i] as Candle).c;
      if (c > hi(i, o.entry)) return { side: 'long', stopDist: o.stopAtr * a };
      if (!o.longOnly && c < lo(i, o.entry)) return { side: 'short', stopDist: o.stopAtr * a };
      return undefined;
    },
    exitRule: (i, side) => {
      if (i < o.exit) return undefined;
      const c = (candles[i] as Candle).c;
      if (side === 'long' && c < lo(i, o.exit)) return 'donchian';
      if (side === 'short' && c > hi(i, o.exit)) return 'donchian';
      return undefined;
    },
  };
}

/** Cruce de medias exponenciales: entra al cruzar, sale al cruzarse de vuelta. Stop inicial a `stopAtr` × ATR. */
export function emaCross(candles: readonly Candle[], o: { fast: number; slow: number; stopAtr: number; longOnly?: boolean }): TrendRule {
  const closes = candles.map((c) => c.c);
  const f = ema(closes, o.fast);
  const s = ema(closes, o.slow);
  const at = (arr: readonly number[], i: number) => arr[i] ?? Number.NaN;
  return {
    strategy: (i, aux) => {
      const a = aux.atr[i] ?? Number.NaN;
      const [f0, s0, f1, s1] = [at(f, i), at(s, i), at(f, i - 1), at(s, i - 1)];
      if (![a, f0, s0, f1, s1].every(Number.isFinite) || a <= 0) return undefined;
      if (f0 > s0 && f1 <= s1) return { side: 'long', stopDist: o.stopAtr * a };
      if (!o.longOnly && f0 < s0 && f1 >= s1) return { side: 'short', stopDist: o.stopAtr * a };
      return undefined;
    },
    exitRule: (i, side) => {
      const [f0, s0] = [at(f, i), at(s, i)];
      if (!Number.isFinite(f0) || !Number.isFinite(s0)) return undefined;
      if (side === 'long' && f0 < s0) return 'cruce';
      if (side === 'short' && f0 > s0) return 'cruce';
      return undefined;
    },
  };
}
