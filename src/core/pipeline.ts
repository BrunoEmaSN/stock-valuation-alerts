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

/**
 * Corte temprano: dirección -> zona -> disparador. El primer paso que no se cumple termina
 * la evaluación y devuelve su motivo (se registra para poder calibrar el sistema).
 * Los filtros, el riesgo y las salidas se agregan en fases siguientes.
 * El orquestador cachea direction/zones por separado; aquí se componen sin caché.
 */
export function evaluateEntry(input: EntryInputs): EntryResult {
  const { cfg } = input;

  const direction = evaluateDirection(input.candles1d, cfg);
  if (!direction.pass) return { pass: false, stage: 'direction', reason: direction.reason };
  const side = direction.data.side;

  const zones = findZones(input.candles1h, side, cfg);
  if (!zones.pass) return { pass: false, stage: 'zone', reason: zones.reason };

  const n = input.candles15m.length;
  const last = input.candles15m[n - 1];
  const prev = input.candles15m[n - 2];
  if (!last || !prev) return { pass: false, stage: 'trigger', reason: 'datos insuficientes: sin velas de la temporalidad chica' };

  const zone = zoneContaining(zones.zones, [prev.c, last.c], cfg);
  if (!zone) return { pass: false, stage: 'zone', reason: 'el precio no está en una zona de confluencia' };

  const trig = evaluateTrigger({ side, candles: input.candles15m, zone, breaks: input.breaks, cfg });
  if (!trig.pass) {
    return { pass: false, stage: 'trigger', reason: trig.reason, detail: trig.detail, breakObserved: trig.breakObserved };
  }
  return {
    pass: true,
    side,
    direction: direction.data,
    zone,
    ...(zones.leg ? { leg: zones.leg } : {}),
    trigger: trig.data,
    breakObserved: trig.breakObserved,
  };
}
