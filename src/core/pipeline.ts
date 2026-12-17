import type { RulesConfig } from './config';
import { evaluateDirection, type DirectionData } from './rules/direction';
import { evaluateTrigger, type BreakObserved, type TriggerData } from './rules/trigger';
import { findZones, zoneContaining, type LegInfo, type Zone } from './rules/zone';
import type { Candle, Side } from './types';

export interface EntryInputs {
  candles1d: readonly Candle[];
  candles1h: readonly Candle[];
  candles15m: readonly Candle[];
  breaks: ReadonlyMap<string, number>;
  cfg: RulesConfig;
}

export type EntryResult =
  | { pass: false; stage: 'direction' | 'zone' | 'trigger'; reason: string; detail?: string[]; breakObserved?: BreakObserved }
  | {
      pass: true;
      side: Side;
      direction: DirectionData;
      zone: Zone;
      /** pata de impulso usada en la zona: de ahí salen los objetivos de salida */
      leg?: LegInfo;
      trigger: TriggerData;
      breakObserved?: BreakObserved;
    };

/** Resultado del contexto (dirección + zonas): cambia como mucho una vez por vela de la temporalidad intermedia. */
export type EntryContext =
  | { pass: false; stage: 'direction' | 'zone'; reason: string }
  | { pass: true; side: Side; direction: DirectionData; zones: Zone[]; leg?: LegInfo };

/**
 * Pasos 1 y 2. `candles1d` es la temporalidad de dirección (diaria; el backtest también prueba semanal).
 * Se separa del disparador para que el orquestador y el backtest lo cacheen y no lo recalculen cada 15 min.
 */
export function evaluateContext(candles1d: readonly Candle[], candles1h: readonly Candle[], cfg: RulesConfig): EntryContext {
  const direction = evaluateDirection(candles1d, cfg);
  if (!direction.pass) return { pass: false, stage: 'direction', reason: direction.reason };
  const side = direction.data.side;
  const zones = findZones(candles1h, side, cfg);
  if (!zones.pass) return { pass: false, stage: 'zone', reason: zones.reason };
  return { pass: true, side, direction: direction.data, zones: zones.zones, ...(zones.leg ? { leg: zones.leg } : {}) };
}

/** Paso 3 sobre un contexto ya calculado. */
export function evaluateEntryFrom(
  ctx: EntryContext,
  candles15m: readonly Candle[],
  breaks: ReadonlyMap<string, number>,
  cfg: RulesConfig,
): EntryResult {
  if (!ctx.pass) return { pass: false, stage: ctx.stage, reason: ctx.reason };
  const { side } = ctx;

  const n = candles15m.length;
  const last = candles15m[n - 1];
  const prev = candles15m[n - 2];
  if (!last || !prev) return { pass: false, stage: 'trigger', reason: 'datos insuficientes: sin velas de la temporalidad chica' };

  const zone = zoneContaining(ctx.zones, [prev.c, last.c], cfg);
  if (!zone) return { pass: false, stage: 'zone', reason: 'el precio no está en una zona de confluencia' };

  const trig = evaluateTrigger({ side, candles: candles15m, zone, breaks, cfg });
  if (!trig.pass) {
    return { pass: false, stage: 'trigger', reason: trig.reason, detail: trig.detail, breakObserved: trig.breakObserved };
  }
  return {
    pass: true,
    side,
    direction: ctx.direction,
    zone,
    ...(ctx.leg ? { leg: ctx.leg } : {}),
    trigger: trig.data,
    breakObserved: trig.breakObserved,
  };
}

/**
 * Corte temprano: dirección -> zona -> disparador. El primer paso que no se cumple termina
 * la evaluación y devuelve su motivo (se registra para poder calibrar el sistema).
 * Los filtros (`filters.ts`) y el plan de riesgo/salidas (`trade.ts`) se aplican después.
 */
export function evaluateEntry(input: EntryInputs): EntryResult {
  const ctx = evaluateContext(input.candles1d, input.candles1h, input.cfg);
  return evaluateEntryFrom(ctx, input.candles15m, input.breaks, input.cfg);
}
