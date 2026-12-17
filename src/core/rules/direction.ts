import { atr } from '../indicators/atr';
import { ema } from '../indicators/ma';
import type { RulesConfig } from '../config';
import type { Candle, Side } from '../types';

export interface DirectionData {
  trend: 'up' | 'down';
  side: Side;
  close: number;
  ema: number;
  atr: number;
  /** distancia cierre−EMA en ATR (con signo) */
  distAtr: number;
  /** pendiente de la EMA en ATR por vela (con signo) */
  slopeAtr: number;
}

export type DirectionResult =
  | { pass: true; data: DirectionData }
  | { pass: false; reason: string };

/**
 * Paso 1 (temporalidad grande, velas diarias CERRADAS).
 * Alcista: cierre sobre la EMA, a más de `minDistanceAtr`, con EMA subiendo al menos `minSlopeAtr`.
 * Bajista: espejo. Cualquier otra combinación = sin dirección (el pipeline se corta).
 */
export function evaluateDirection(candles: readonly Candle[], cfg: RulesConfig): DirectionResult {
  const d = cfg.direction;
  const need = Math.max(d.minCandles, d.emaPeriod + d.slopeLookback + 1, d.atrPeriod + 1);
  if (candles.length < need) {
    return { pass: false, reason: `datos insuficientes: ${candles.length}/${need} velas diarias` };
  }
  const closes = candles.map((c) => c.c);
  const emaS = ema(closes, d.emaPeriod);
  const atrS = atr(candles, d.atrPeriod);
  const n = candles.length - 1;
  const e = emaS[n] ?? Number.NaN;
  const ePrev = emaS[n - d.slopeLookback] ?? Number.NaN;
  const a = atrS[n] ?? Number.NaN;
  const close = closes[n] ?? Number.NaN;
  if (![e, ePrev, a, close].every(Number.isFinite) || a <= 0) {
    return { pass: false, reason: 'indicadores no calculables (datos inválidos)' };
  }

  const distAtr = (close - e) / a;
  const slopeAtr = (e - ePrev) / d.slopeLookback / a;
  const fmt = (x: number) => x.toFixed(2);

  if (Math.abs(distAtr) < d.minDistanceAtr) {
    return { pass: false, reason: `lateral: precio pegado a la EMA (${fmt(distAtr)} ATR < ${d.minDistanceAtr})` };
  }
  if (distAtr > 0 && slopeAtr >= d.minSlopeAtr) {
    return { pass: true, data: { trend: 'up', side: 'long', close, ema: e, atr: a, distAtr, slopeAtr } };
  }
  if (distAtr < 0 && slopeAtr <= -d.minSlopeAtr) {
    return { pass: true, data: { trend: 'down', side: 'short', close, ema: e, atr: a, distAtr, slopeAtr } };
  }
  if (Math.abs(slopeAtr) < d.minSlopeAtr) {
    return { pass: false, reason: `lateral: EMA plana (pendiente ${fmt(slopeAtr)} ATR/vela)` };
  }
  return {
    pass: false,
    reason: `sin dirección: precio (${fmt(distAtr)} ATR) y pendiente de la EMA (${fmt(slopeAtr)}) se contradicen`,
  };
}
