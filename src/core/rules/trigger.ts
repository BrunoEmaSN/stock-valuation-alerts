import { pivots } from '../indicators/pivots';
import type { RulesConfig } from '../config';
import type { Candle, Side } from '../types';
import { mirrorCandle } from '../mirror';
import type { Zone } from './zone';

export type TriggerKind = 'rejection' | 'structure' | 'breakout';

export interface BreakObserved {
  /** clave estable del nivel roto: la persiste el orquestador para contar rupturas */
  levelKey: string;
  price: number;
}

export interface TriggerData {
  kind: TriggerKind;
  /** nivel relevante (pivote de estructura roto, borde de zona roto) si aplica */
  level?: number;
  /** apertura de la vela que disparó */
  candleT: number;
}

export type TriggerResult =
  | { pass: true; data: TriggerData; breakObserved?: BreakObserved }
  | { pass: false; reason: string; detail?: string[]; breakObserved?: BreakObserved };

export interface TriggerInput {
  side: Side;
  /** velas de la temporalidad chica, CERRADAS, ascendentes */
  candles: readonly Candle[];
  zone: Zone;
  /** veces que cada nivel ya fue roto (clave -> cantidad). Lo mantiene el orquestador. */
  breaks: ReadonlyMap<string, number>;
  cfg: RulesConfig;
}

/** Clave de nivel estable ante pequeñas variaciones: 4 cifras significativas. */
export function levelKey(side: Side, price: number): string {
  return `${side}:${Number(price.toPrecision(4))}`;
}

// --- Espejo: el short se evalúa como un long sobre precios negados. Una sola lógica, dos lados.
const mirrorZone = (z: Zone): Zone => ({
  ...z,
  low: -z.high,
  high: -z.low,
  mid: -z.mid,
  levels: z.levels.map((l) => ({ ...l, price: -l.price })),
});

/**
 * Paso 3 (temporalidad chica, velas CERRADAS). Se evalúa la ÚLTIMA vela cerrada.
 * Tres disparadores, en este orden de prioridad:
 *  - rejection: la vela toca la zona, deja mecha larga del lado del rechazo y cierra
 *    del lado correcto (más allá del punto medio de la zona).
 *  - structure: tras tocar la zona, un cierre rompe el último pivote menor (cambio de estructura).
 *  - breakout: cierre que atraviesa el borde de la zona a favor. NO se opera la primera
 *    ruptura de un nivel: se registra (breakObserved) y se espera el retesteo.
 */
export function evaluateTrigger(input: TriggerInput): TriggerResult {
  const { side, cfg } = input;
  const t = cfg.trigger;
  const sign = side === 'long' ? 1 : -1;
  const candles = side === 'long' ? input.candles : input.candles.map(mirrorCandle);
  const zone = side === 'long' ? input.zone : mirrorZone(input.zone);
  const unsign = (p: number) => sign * p;

  const n = candles.length;
  const need = Math.max(t.structureWindow, 2 * t.structurePivotSide + 3);
  if (n < need) return { pass: false, reason: `datos insuficientes: ${n}/${need} velas de la temporalidad chica` };

  const last = candles[n - 1] as Candle;
  const prev = candles[n - 2] as Candle;
  const prox = cfg.zone.proximityAtr * zone.atr;
  const zoneHi = zone.high + prox;

  // Ruptura del borde de la zona a favor (en el espacio espejado, siempre hacia arriba).
  const crossed = prev.c <= zone.high && last.c > zone.high;
  const rawEdge = side === 'long' ? input.zone.high : input.zone.low;
  const key = levelKey(side, rawEdge);
  const breakObserved: BreakObserved | undefined = crossed ? { levelKey: key, price: rawEdge } : undefined;
  const withBreak = <T extends object>(r: T): T & { breakObserved?: BreakObserved } =>
    breakObserved ? { ...r, breakObserved } : r;

  // 1) Rechazo
  const range = last.h - last.l;
  const touched = last.l <= zoneHi;
  const penetration = zone.low - last.l; // cuánto perforó por debajo de la zona
  const wickPct = range > 0 ? (Math.min(last.o, last.c) - last.l) / range : 0;
  if (range > 0) {
    if (
      touched &&
      wickPct >= t.wickRatio &&
      last.c > zone.mid &&
      penetration <= t.maxPenetrationAtr * zone.atr
    ) {
      return withBreak({ pass: true as const, data: { kind: 'rejection' as const, candleT: last.t } });
    }
  }

  // 2) Cambio de estructura
  const win = candles.slice(-t.structureWindow);
  let idxMin = 0;
  win.forEach((c, i) => {
    if (c.l <= (win[idxMin] as Candle).l) idxMin = i;
  });
  const winTouched = (win[idxMin] as Candle).l <= zoneHi;
  let structPivot: number | undefined;
  if (winTouched) {
    const highs = pivots(win, t.structurePivotSide).filter((p) => p.kind === 'high' && p.i > idxMin);
    const ph = highs[highs.length - 1];
    structPivot = ph?.price;
    if (ph && last.c > ph.price && prev.c <= ph.price) {
      return withBreak({
        pass: true as const,
        data: { kind: 'structure' as const, level: unsign(ph.price), candleT: last.t },
      });
    }
  }

  // 3) Ruptura (con la regla de la primera ruptura)
  if (t.breakout.enabled && crossed) {
    const count = input.breaks.get(key) ?? 0;
    if (t.breakout.skipFirstBreak && count === 0) {
      return {
        pass: false,
        reason: `primera ruptura de ${rawEdge}: se espera retesteo`,
        breakObserved: { levelKey: key, price: rawEdge },
      };
    }
    return withBreak({
      pass: true as const,
      data: { kind: 'breakout' as const, level: rawEdge, candleT: last.t },
    });
  }

  // Desglose para diagnóstico (no cambia la decisión). Se informa en precios reales, no espejados.
  const ok = (b: boolean) => (b ? '✔' : '✘');
  const detail: string[] = [];
  if (last.c < zone.low) {
    detail.push('la zona fue superada por el precio: el cierre quedó más allá de su borde lejano');
  }
  detail.push(`${ok(touched)} la vela toca la zona (con tolerancia)`);
  detail.push(`${ok(wickPct >= t.wickRatio)} mecha de rechazo ${(wickPct * 100).toFixed(0)}% (mínimo ${(t.wickRatio * 100).toFixed(0)}%)`);
  detail.push(`${ok(last.c > zone.mid)} cierre ${side === 'long' ? 'sobre' : 'bajo'} el centro de la zona (${unsign(zone.mid)})`);
  detail.push(
    `${ok(penetration <= t.maxPenetrationAtr * zone.atr)} perforación ${(Math.max(0, penetration) / zone.atr).toFixed(2)} ATR (máximo ${t.maxPenetrationAtr})`,
  );
  detail.push(
    !winTouched
      ? `✘ estructura: en las últimas ${t.structureWindow} velas el precio no tocó la zona`
      : structPivot === undefined
        ? '✘ estructura: no hay pivote menor para romper tras el toque'
        : `✘ estructura: el cierre no rompió el pivote ${unsign(structPivot)}`,
  );
  detail.push(`✘ ruptura: el cierre no cruzó el borde ${rawEdge}`);
  return withBreak({ pass: false as const, reason: 'sin disparador en la última vela', detail });
}
