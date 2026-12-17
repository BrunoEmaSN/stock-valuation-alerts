import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { evaluateDirection } from '../src/core/rules/direction';
import { DAY, candlesFromCloses, path } from './series';

const daily = (closes: number[]) => candlesFromCloses(closes, { stepMs: DAY, rangePct: 0.01 });
const cfg = DEFAULT_CONFIG;

describe('paso 1: dirección', () => {
  it('tendencia alcista -> long', () => {
    const r = evaluateDirection(daily(path([[0, 100], [299, 300]], 1)), cfg);
    expect(r.pass).toBe(true);
    if (r.pass) {
      expect(r.data.side).toBe('long');
      expect(r.data.distAtr).toBeGreaterThan(cfg.direction.minDistanceAtr);
      expect(r.data.slopeAtr).toBeGreaterThan(cfg.direction.minSlopeAtr);
    }
  });

  it('tendencia bajista -> short', () => {
    const r = evaluateDirection(daily(path([[0, 300], [299, 100]], 1)), cfg);
    expect(r.pass).toBe(true);
    if (r.pass) expect(r.data.side).toBe('short');
  });

  it('mercado lateral -> se corta', () => {
    const r = evaluateDirection(daily(path([[0, 100], [299, 100]], 2, 0.3)), cfg);
    expect(r.pass).toBe(false);
    if (!r.pass) expect(r.reason).toMatch(/lateral|sin dirección/);
  });

  it('precio pegado a la EMA -> lateral', () => {
    const strict = { ...cfg, direction: { ...cfg.direction, minDistanceAtr: 50 } };
    const r = evaluateDirection(daily(path([[0, 100], [299, 300]], 1)), strict);
    expect(r).toMatchObject({ pass: false });
    if (!r.pass) expect(r.reason).toMatch(/pegado a la EMA/);
  });

  it('EMA plana -> lateral', () => {
    const strict = { ...cfg, direction: { ...cfg.direction, minSlopeAtr: 50 } };
    const r = evaluateDirection(daily(path([[0, 100], [299, 300]], 1)), strict);
    expect(r.pass).toBe(false);
    if (!r.pass) expect(r.reason).toMatch(/EMA plana/);
  });

  it('en tendencia alcista, un cierre muy por debajo de la EMA no da dirección (se contradicen)', () => {
    const closes = path([[0, 100], [298, 300]], 1);
    closes.push(275); // cierre por debajo de la EMA (~283) mientras la EMA todavía sube
    const r = evaluateDirection(daily(closes), cfg);
    expect(r.pass).toBe(false);
    if (!r.pass) expect(r.reason).toMatch(/se contradicen/);
  });

  it('datos insuficientes -> se corta con el motivo', () => {
    const r = evaluateDirection(daily(path([[0, 100], [49, 120]])), cfg);
    expect(r.pass).toBe(false);
    if (!r.pass) expect(r.reason).toMatch(/datos insuficientes/);
  });
});
