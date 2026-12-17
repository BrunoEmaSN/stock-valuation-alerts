import { atr } from '../indicators/atr';
import { fibRetracement, lastImpulseLeg } from '../indicators/fib';
import { ema } from '../indicators/ma';
import { pivots } from '../indicators/pivots';
import { zigzag } from '../indicators/zigzag';
import type { RulesConfig } from '../config';
import type { Candle, Side } from '../types';

export type ToolType = 'pivot' | 'fib' | 'ema';

export interface Level {
  price: number;
  tool: ToolType;
  label: string;
  /** apertura de la vela del pivote (solo pivotes): permite ubicarlo en el gráfico */
  t?: number;
}

/** Pata de impulso usada para los retrocesos de Fibonacci (para poder verificarla en el gráfico). */
export interface LegInfo {
  fromPrice: number;
  fromT: number;
  toPrice: number;
  toT: number;
}

export interface Zone {
  low: number;
  high: number;
  mid: number;
  /** tipos de herramienta distintos que coinciden */
  tools: ToolType[];
  levels: Level[];
  /** ATR de la temporalidad intermedia al calcularla: base de tolerancias y del stop */
  atr: number;
}

export type ZonesResult =
  | { pass: true; zones: Zone[]; atr: number; leg?: LegInfo }
  | { pass: false; reason: string };

/**
 * Agrupa niveles cercanos. Voraz desde el nivel más bajo: un cluster abarca como máximo
 * `tol` de ancho desde su primer nivel. Se queda con los que reúnen >= minTools
 * tipos de herramienta DISTINTOS (dos pivotes juntos no son confluencia).
 */
export function clusterLevels(
  levels: readonly Level[],
  tol: number,
  minTools: number,
  atrValue: number,
): Zone[] {
  const sorted = [...levels].sort((a, b) => a.price - b.price);
  const zones: Zone[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i] as Level;
    const group: Level[] = [start];
    let j = i + 1;
    while (j < sorted.length && (sorted[j] as Level).price - start.price <= tol) {
      group.push(sorted[j] as Level);
      j++;
    }
    const tools = [...new Set(group.map((l) => l.tool))];
    if (tools.length >= minTools) {
      const low = (group[0] as Level).price;
      const high = (group[group.length - 1] as Level).price;
      zones.push({ low, high, mid: (low + high) / 2, tools, levels: group, atr: atrValue });
    }
    i = j;
  }
  return zones;
}

/**
 * Paso 2 (temporalidad intermedia, velas CERRADAS): zonas donde coinciden varias herramientas
 * (pivotes previos, retrocesos de Fibonacci de la última pata a favor, EMAs). Cacheable por hora.
 */
export function findZones(candles: readonly Candle[], side: Side, cfg: RulesConfig): ZonesResult {
  const z = cfg.zone;
  const need = Math.max(z.minCandles, z.atrPeriod + 2 * z.pivotSide + 2);
  if (candles.length < need) {
    return { pass: false, reason: `datos insuficientes: ${candles.length}/${need} velas de la temporalidad intermedia` };
  }
  const atrS = atr(candles, z.atrPeriod);
  const lastAtr = atrS[candles.length - 1] ?? Number.NaN;
  if (!Number.isFinite(lastAtr) || lastAtr <= 0) {
    return { pass: false, reason: 'ATR no calculable (datos inválidos)' };
  }

  const start = Math.max(0, candles.length - z.pivotLookback);
  const win = candles.slice(start);
  const levels: Level[] = [];

  for (const p of pivots(win, z.pivotSide)) {
    levels.push({
      price: p.price,
      tool: 'pivot',
      label: `pivote ${p.kind === 'high' ? 'alto' : 'bajo'}`,
      t: (win[p.i] as Candle).t,
    });
  }

  const swings = zigzag(win, atrS.slice(start), z.swingAtrMult);
  const leg = lastImpulseLeg(swings, side);
  if (leg) {
    for (const r of z.fibRatios) {
      levels.push({ price: fibRetracement(leg, r), tool: 'fib', label: `fib ${r}` });
    }
  }

  const closes = candles.map((c) => c.c);
  for (const period of z.emaPeriods) {
    const v = ema(closes, period)[candles.length - 1] ?? Number.NaN;
    if (Number.isFinite(v)) levels.push({ price: v, tool: 'ema', label: `EMA${period}` });
  }

  const zones = clusterLevels(levels, z.clusterAtr * lastAtr, z.minTools, lastAtr);
  const legInfo: LegInfo | undefined = leg
    ? {
        fromPrice: leg.from.price,
        fromT: (win[leg.from.i] as Candle).t,
        toPrice: leg.to.price,
        toT: (win[leg.to.i] as Candle).t,
      }
    : undefined;
  return { pass: true, zones, atr: lastAtr, ...(legInfo ? { leg: legInfo } : {}) };
}

/**
 * Zona en la que está el precio (a menos de `proximityAtr` × ATR de sus bordes).
 * Acepta varios precios (p. ej. cierre previo y actual) para no perder una ruptura
 * cuya vela cerró lejos de la zona. Con varias candidatas, la más cercana al último precio.
 */
export function zoneContaining(zones: readonly Zone[], prices: readonly number[], cfg: RulesConfig): Zone | undefined {
  const last = prices[prices.length - 1];
  if (last === undefined) return undefined;
  let best: Zone | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const zone of zones) {
    const prox = cfg.zone.proximityAtr * zone.atr;
    const inside = prices.some((p) => p >= zone.low - prox && p <= zone.high + prox);
    if (!inside) continue;
    const dist = Math.abs(zone.mid - last);
    if (dist < bestDist) {
      best = zone;
      bestDist = dist;
    }
  }
  return best;
}
