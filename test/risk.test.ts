import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { floorToStep, planRisk } from '../src/core/risk/risk';
import type { Zone } from '../src/core/rules/zone';
import type { Side } from '../src/core/types';

const K = 200;
// atr 2, colchón 0.25 ATR = 0.5
const longZone: Zone = { low: 96, high: 100, mid: 98, tools: ['pivot', 'fib'], levels: [], atr: 2 };
const shortZone: Zone = { ...longZone, low: K - longZone.high, high: K - longZone.low, mid: K - longZone.mid };
const risk = (side: Side, entry: number, over: Partial<Parameters<typeof planRisk>[0]> = {}) =>
  planRisk({ side, entry, zone: side === 'long' ? longZone : shortZone, riskAmount: 100, cfg: DEFAULT_CONFIG, ...over });

describe('riesgo: stop, 1R y tamaño', () => {
  it('long: stop bajo el borde inferior de la zona + 0.25 ATR; 1R = entrada − stop; tamaño = riesgo / R', () => {
    const r = risk('long', 101);
    expect(r.pass).toBe(true);
    if (!r.pass) return;
    expect(r.plan.stop).toBe(95.5);
    expect(r.plan.r).toBe(5.5);
    expect(r.plan.rAtr).toBeCloseTo(2.75);
    expect(r.plan.size).toBeCloseTo(100 / 5.5);
    expect(r.plan.riskAmount).toBeCloseTo(100);
    expect(r.plan.notional).toBeCloseTo((100 / 5.5) * 101);
  });

  it('short: espejo exacto del long (mismo R, mismo tamaño)', () => {
    const l = risk('long', 101);
    const s = risk('short', K - 101);
    if (!l.pass || !s.pass) throw new Error('debían pasar');
    expect(s.plan.stop).toBeCloseTo(K - l.plan.stop);
    expect(s.plan.r).toBeCloseTo(l.plan.r);
    expect(s.plan.size).toBeCloseTo(l.plan.size);
  });

  it('el tamaño se redondea hacia abajo: nunca arriesga más de lo pedido', () => {
    const r = risk('long', 101, { qtyStep: 0.5 });
    if (!r.pass) throw new Error('debía pasar');
    expect(r.plan.size).toBe(18); // 100/5.5 = 18.18 -> 18
    expect(r.plan.riskAmount).toBeLessThanOrEqual(100);
  });

  it('redondeo hacia abajo aunque la fracción sea >= 0.5 (round lo pasaría del riesgo pedido)', () => {
    const r = risk('long', 101, { riskAmount: 100.65, qtyStep: 0.5 }); // 100.65/5.5 = 18.3
    if (!r.pass) throw new Error('debía pasar');
    expect(r.plan.size).toBe(18);
    expect(r.plan.riskAmount).toBeLessThanOrEqual(100.65);
  });

  it('tamaño menor al mínimo del contrato -> no pasa', () => {
    expect(risk('long', 101, { qtyStep: 50 })).toMatchObject({ pass: false });
  });

  it('precio ya más allá del stop (long: entrada <= stop; short: entrada >= stop) -> no pasa', () => {
    expect(risk('long', 95.5)).toMatchObject({ pass: false });
    expect(risk('long', 90)).toMatchObject({ pass: false });
    expect(risk('short', K - 95.5)).toMatchObject({ pass: false });
  });

  it('entradas inválidas', () => {
    expect(risk('long', Number.NaN)).toMatchObject({ pass: false });
    expect(risk('long', 101, { riskAmount: 0 })).toMatchObject({ pass: false });
    expect(risk('long', 101, { riskAmount: -5 })).toMatchObject({ pass: false });
    expect(risk('long', 101, { zone: { ...longZone, atr: 0 } })).toMatchObject({ pass: false });
  });

  it('el colchón es un parámetro: con 0 el stop queda justo en el borde', () => {
    const cfg = { ...DEFAULT_CONFIG, risk: { stopBufferAtr: 0 } };
    const r = risk('long', 101, { cfg });
    if (!r.pass) throw new Error('debía pasar');
    expect(r.plan.stop).toBe(96);
  });

  it('floorToStep tolera coma flotante', () => {
    expect(floorToStep(0.3, 0.1)).toBe(0.3);
    expect(floorToStep(1.0000000001, 0.001)).toBe(1);
    expect(floorToStep(5, 0)).toBe(5);
    expect(floorToStep(0.69, 0.1)).toBe(0.6);
  });
});
