import type { RulesConfig } from './config';
import type { Zone } from './rules/zone';
import type { Side } from './types';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * ¿Está `now` (ms UTC) dentro de la ventana operativa? Es pura: la hora entra por parámetro.
 * Rige con la hora de CIERRE de la vela que decide: una vela 15m que cierra a las 12:00 UTC entra; la que cierra a las 02:00 no.
 */
export function inSession(now: number, cfg: RulesConfig): boolean {
  const f = cfg.filters;
  if (!f.sessionEnabled) return true;
  const h = (((now % DAY_MS) + DAY_MS) % DAY_MS) / HOUR_MS;
  return f.sessionStartUtcHour <= f.sessionEndUtcHour
    ? h >= f.sessionStartUtcHour && h < f.sessionEndUtcHour
    : h >= f.sessionStartUtcHour || h < f.sessionEndUtcHour;
}

export type FilterResult = { pass: true } | { pass: false; filter: 'brokenZone' | 'minRAtr' | 'minRCost'; reason: string };

/** Zona rota: el precio de entrada ya está más allá del borde que la invalida (long: bajo el piso; short: sobre el techo). */
export function checkZoneIntact(side: Side, entry: number, zone: Zone, cfg: RulesConfig): FilterResult {
  if (!cfg.filters.rejectBrokenZone) return { pass: true };
  const broken = side === 'long' ? entry < zone.low : entry > zone.high;
  return broken
    ? { pass: false, filter: 'brokenZone', reason: 'la zona ya fue superada por el precio: no sirve de invalidación' }
    : { pass: true };
}

/** R mínimo: en ATR de la zona y/o como múltiplo del costo ida y vuelta. Cada uno se desactiva con 0. */
export function checkMinR(r: number, entry: number, zoneAtr: number, cfg: RulesConfig): FilterResult {
  const f = cfg.filters;
  if (f.minRAtr > 0 && r < f.minRAtr * zoneAtr) {
    return { pass: false, filter: 'minRAtr', reason: `R de ${(r / zoneAtr).toFixed(2)} ATR: menor al mínimo de ${f.minRAtr} ATR` };
  }
  if (f.minRCostMult > 0) {
    const roundTrip = (2 * f.costBpsPerSide * entry) / 10_000;
    if (r < f.minRCostMult * roundTrip) {
      return {
        pass: false,
        filter: 'minRCost',
        reason: `el costo ida y vuelta es ${(roundTrip / r).toFixed(2)}R: mayor al máximo de ${(1 / f.minRCostMult).toFixed(2)}R`,
      };
    }
  }
  return { pass: true };
}
