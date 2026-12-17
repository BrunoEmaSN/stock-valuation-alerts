import type { Side } from '../types';
import type { Swing } from './zigzag';

export interface Leg {
  from: Swing;
  to: Swing;
}

/**
 * Última pata de impulso confirmada a favor de la dirección:
 * long  -> mínimo -> máximo (pata alcista)
 * short -> máximo -> mínimo (pata bajista)
 */
export function lastImpulseLeg(swings: readonly Swing[], side: Side): Leg | undefined {
  const wantTo = side === 'long' ? 'high' : 'low';
  for (let k = swings.length - 1; k >= 1; k--) {
    const to = swings[k] as Swing;
    const from = swings[k - 1] as Swing;
    if (to.kind === wantTo && from.kind !== wantTo) return { from, to };
  }
  return undefined;
}

/** Retroceso: cuánto de la pata se devolvió. level(r) = to − r × (to − from). */
export function fibRetracement(leg: Leg, ratio: number): number {
  return leg.to.price - ratio * (leg.to.price - leg.from.price);
}

/** Extensión: proyección de la pata desde su origen. level(r) = from + r × (to − from). */
export function fibExtension(leg: Leg, ratio: number): number {
  return leg.from.price + ratio * (leg.to.price - leg.from.price);
}
