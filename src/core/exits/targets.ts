import type { RulesConfig } from '../config';
import type { LegInfo } from '../rules/zone';
import type { Side } from '../types';

export interface ExitTargets {
  /** objetivo 1: el swing previo (extremo de la pata de impulso) */
  tp1: number;
  /** objetivo 2: extensión fib de la pata */
  tp2: number;
  /** distancias al objetivo en múltiplos de R */
  tp1R: number;
  tp2R: number;
  /** reparto de la posición: lo que no es tp1 ni tp2 es el runner (trailing) */
  fractions: { tp1: number; tp2: number; runner: number };
}

export type TargetsResult = { pass: true; targets: ExitTargets } | { pass: false; reason: string };

/**
 * Objetivos de salida a partir de la última pata de impulso a favor:
 *  - tp1 = el extremo de la pata (swing previo): el precio ya reaccionó ahí.
 *  - tp2 = from + ratio × (to − from), la extensión fib de la misma pata (1.272 / 1.618).
 * `r` es 1R en precio. Falla si los objetivos no quedan, en orden, del lado favorable de la entrada.
 */
export function planTargets(input: { side: Side; entry: number; r: number; leg: LegInfo | undefined; cfg: RulesConfig }): TargetsResult {
  const { side, entry, r, leg, cfg } = input;
  const e = cfg.exits;
  if (!leg) return { pass: false, reason: 'sin pata de impulso confirmada: no hay objetivos' };
  if (!(r > 0)) return { pass: false, reason: 'R inválido' };
  const runner = 1 - e.tp1Fraction - e.tp2Fraction;
  if (e.tp1Fraction < 0 || e.tp2Fraction < 0 || runner < -1e-9) {
    throw new Error('configuración inválida: tp1Fraction + tp2Fraction debe estar entre 0 y 1');
  }

  const sign = side === 'long' ? 1 : -1;
  const tp1 = leg.toPrice;
  const tp2 = leg.fromPrice + e.tp2ExtensionRatio * (leg.toPrice - leg.fromPrice);
  if (!(sign * (tp1 - entry) > 0)) return { pass: false, reason: 'el objetivo 1 (swing previo) no está a favor de la entrada' };
  if (!(sign * (tp2 - tp1) > 0)) return { pass: false, reason: 'el objetivo 2 (extensión fib) no supera al objetivo 1' };

  return {
    pass: true,
    targets: {
      tp1,
      tp2,
      tp1R: (sign * (tp1 - entry)) / r,
      tp2R: (sign * (tp2 - entry)) / r,
      fractions: { tp1: e.tp1Fraction, tp2: e.tp2Fraction, runner: Math.max(0, runner) },
    },
  };
}
