import type { RulesConfig } from '../config';
import { rulesVersion } from '../config';
import { atr } from '../indicators/atr';
import { floorToStep } from '../risk/risk';
import type { Candle, Side } from '../types';
import { adverseLevel, breaksAdverse, breaksFavorable, favorableLevel } from './channel';

export interface TrendEntry {
  side: Side;
  /** apertura de la vela diaria cuyo cierre dio la señal */
  candleT: number;
  /** precio de referencia de la entrada: el cierre de esa vela */
  entry: number;
  /** nivel del canal que se rompió */
  brokenLevel: number;
  atr: number;
  /** 1R en precio = stopAtr × ATR */
  stopDist: number;
  stop: number;
}

export type TrendEntryResult = { pass: true; entry: TrendEntry } | { pass: false; reason: string };

const need = (cfg: RulesConfig) => Math.max(cfg.trend.minCandles, cfg.trend.entryPeriod + 1, cfg.trend.exitPeriod + 1, cfg.trend.atrPeriod + 2);

/**
 * Evalúa la ÚLTIMA vela diaria cerrada de `candles` (ascendentes, todas cerradas).
 * Entra a favor de la ruptura del canal de `entryPeriod` velas anteriores. Long y short usan la misma lógica
 * (`channel.ts` trabaja con el lado como parámetro). Stop inicial = `stopAtr` × ATR; 1R = esa distancia.
 */
export function evaluateTrendEntry(candles: readonly Candle[], cfg: RulesConfig): TrendEntryResult {
  const t = cfg.trend;
  const n = candles.length;
  if (n < need(cfg)) return { pass: false, reason: `datos insuficientes: ${n}/${need(cfg)} velas diarias` };
  const i = n - 1;
  const last = candles[i] as Candle;
  const a = atr(candles, t.atrPeriod)[i] ?? Number.NaN;
  if (!Number.isFinite(a) || a <= 0) return { pass: false, reason: 'ATR no calculable (datos inválidos)' };

  const sides: Side[] = t.longOnly ? ['long'] : ['long', 'short'];
  for (const side of sides) {
    if (!breaksFavorable(candles, i, t.entryPeriod, side)) continue;
    const stopDist = t.stopAtr * a;
    return {
      pass: true,
      entry: {
        side,
        candleT: last.t,
        entry: last.c,
        brokenLevel: favorableLevel(candles, i, t.entryPeriod, side),
        atr: a,
        stopDist,
        stop: side === 'long' ? last.c - stopDist : last.c + stopDist,
      },
    };
  }
  const hi = favorableLevel(candles, i, t.entryPeriod, 'long');
  const lo = favorableLevel(candles, i, t.entryPeriod, 'short');
  return { pass: false, reason: `sin ruptura: cierre ${last.c} dentro del canal de ${t.entryPeriod} días [${lo}, ${hi}]` };
}

export interface TrendExit {
  exit: boolean;
  /** nivel del canal de salida contra el que se comparó el cierre */
  level: number;
  reason: string;
}

/** ¿La última vela diaria cerrada obliga a salir de una posición `side`? Cierre que rompe el canal de `exitPeriod` velas anteriores. */
export function evaluateTrendExit(candles: readonly Candle[], side: Side, cfg: RulesConfig): TrendExit {
  const p = cfg.trend.exitPeriod;
  const n = candles.length;
  if (n < p + 1) return { exit: false, level: Number.NaN, reason: `datos insuficientes: ${n}/${p + 1} velas diarias` };
  const i = n - 1;
  const level = adverseLevel(candles, i, p, side);
  const exit = breaksAdverse(candles, i, p, side);
  const c = (candles[i] as Candle).c;
  return {
    exit,
    level,
    reason: exit ? `cierre ${c} rompió el ${side === 'long' ? 'mínimo' : 'máximo'} de ${p} días (${level})` : `cierre ${c} dentro del canal de salida (${level})`,
  };
}

export interface TrendLevels {
  /** el cierre de MAÑANA superaría este nivel -> entrada long */
  longEntryAbove: number;
  /** el cierre de MAÑANA rompería este nivel -> entrada short */
  shortEntryBelow: number;
  /** nivel de salida de una posición long (cierre bajo este nivel) y de una short (cierre sobre este nivel) */
  longExitBelow: number;
  shortExitAbove: number;
}

/** Niveles que se vigilan en la PRÓXIMA vela: canales de las últimas N velas, incluida la última cerrada. */
export function nextTrendLevels(candles: readonly Candle[], cfg: RulesConfig): TrendLevels {
  const n = candles.length;
  const t = cfg.trend;
  return {
    longEntryAbove: favorableLevel(candles, n, t.entryPeriod, 'long'),
    shortEntryBelow: favorableLevel(candles, n, t.entryPeriod, 'short'),
    longExitBelow: adverseLevel(candles, n, t.exitPeriod, 'long'),
    shortExitAbove: adverseLevel(candles, n, t.exitPeriod, 'short'),
  };
}

export interface TrendPlan {
  side: Side;
  entry: number;
  stop: number;
  /** 1R en precio */
  r: number;
  /** 1R como % del precio de entrada */
  rPct: number;
  /** cantidad (contrato lineal), redondeada hacia abajo: size × r <= riskAmount */
  size: number;
  notional: number;
  /** riesgo real en moneda de cotización tras redondear */
  riskAmount: number;
  rulesVersion: string;
}

export type TrendPlanResult = { pass: true; plan: TrendPlan } | { pass: false; reason: string };

/** Tamaño de la posición para arriesgar `riskAmount` si salta el stop. El core no conoce el equity: lo recibe ya decidido. */
export function planTrend(entry: TrendEntry, riskAmount: number, cfg: RulesConfig, qtyStep?: number): TrendPlanResult {
  if (!Number.isFinite(riskAmount) || riskAmount <= 0) return { pass: false, reason: 'el riesgo por operación debe ser positivo' };
  if (!(entry.stopDist > 0)) return { pass: false, reason: 'R inválido' };
  const size = floorToStep(riskAmount / entry.stopDist, qtyStep ?? 0);
  if (!(size > 0)) return { pass: false, reason: 'el tamaño resultante es menor al mínimo del contrato' };
  return {
    pass: true,
    plan: {
      side: entry.side,
      entry: entry.entry,
      stop: entry.stop,
      r: entry.stopDist,
      rPct: (entry.stopDist / entry.entry) * 100,
      size,
      notional: size * entry.entry,
      riskAmount: size * entry.stopDist,
      rulesVersion: rulesVersion(cfg),
    },
  };
}
