import type { RulesConfig } from '../config';
import type { Zone } from '../rules/zone';
import type { Side } from '../types';

export interface RiskPlan {
  side: Side;
  entry: number;
  stop: number;
  /** 1R en precio: |entrada − stop| */
  r: number;
  /** 1R medido en ATR de la zona (informativo; los filtros lo usarán) */
  rAtr: number;
  /** cantidad en unidades del activo base (contrato lineal): size × r = riesgo real */
  size: number;
  notional: number;
  /** riesgo real en moneda de cotización tras redondear el tamaño hacia abajo */
  riskAmount: number;
}

export type RiskResult = { pass: true; plan: RiskPlan } | { pass: false; reason: string };

export interface RiskInput {
  side: Side;
  entry: number;
  zone: Zone;
  /** cuánto se está dispuesto a perder si salta el stop, en moneda de cotización */
  riskAmount: number;
  /** paso mínimo de cantidad del contrato (el tamaño se redondea HACIA ABAJO) */
  qtyStep?: number;
  cfg: RulesConfig;
}

/** Redondeo hacia abajo a múltiplos de `step`, tolerante al error de coma flotante. */
export function floorToStep(x: number, step: number): number {
  if (!(step > 0)) return x;
  return Number((Math.floor(x / step + 1e-9) * step).toFixed(12));
}

/**
 * Riesgo: el stop va más allá del borde de la zona (lado contrario a la dirección) más un colchón de ATR.
 * 1R = |entrada − stop|. Tamaño = riesgo / R. La zona es la invalidación: si el precio la pierde, la idea falló.
 */
export function planRisk(input: RiskInput): RiskResult {
  const { side, entry, zone, riskAmount, qtyStep, cfg } = input;
  if (!Number.isFinite(entry) || entry <= 0) return { pass: false, reason: 'precio de entrada inválido' };
  if (!Number.isFinite(riskAmount) || riskAmount <= 0) return { pass: false, reason: 'el riesgo por operación debe ser positivo' };
  if (!(zone.atr > 0)) return { pass: false, reason: 'la zona no tiene ATR válido' };

  const buffer = cfg.risk.stopBufferAtr * zone.atr;
  const stop = side === 'long' ? zone.low - buffer : zone.high + buffer;
  const r = side === 'long' ? entry - stop : stop - entry;
  if (!(r > 0)) return { pass: false, reason: 'el precio ya está más allá del stop: la zona no sirve de invalidación' };

  const size = floorToStep(riskAmount / r, qtyStep ?? 0);
  if (!(size > 0)) return { pass: false, reason: 'el tamaño resultante es menor al mínimo del contrato' };

  return {
    pass: true,
    plan: { side, entry, stop, r, rAtr: r / zone.atr, size, notional: size * entry, riskAmount: size * r },
  };
}
