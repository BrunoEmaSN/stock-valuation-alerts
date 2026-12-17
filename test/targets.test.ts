import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { planTargets } from '../src/core/exits/targets';
import type { LegInfo } from '../src/core/rules/zone';

const K = 400;
// pata alcista 100 -> 160 (60 de largo)
const upLeg: LegInfo = { fromPrice: 100, fromT: 0, toPrice: 160, toT: 1 };
const downLeg: LegInfo = { fromPrice: K - 100, fromT: 0, toPrice: K - 160, toT: 1 };

describe('objetivos de salida', () => {
  it('long: tp1 = extremo de la pata; tp2 = extensión 1.272; múltiplos de R', () => {
    const r = planTargets({ side: 'long', entry: 124, r: 6, leg: upLeg, cfg: DEFAULT_CONFIG });
    if (!r.pass) throw new Error(r.reason);
    expect(r.targets.tp1).toBe(160);
    expect(r.targets.tp2).toBeCloseTo(100 + 1.272 * 60);
    expect(r.targets.tp1R).toBeCloseTo(6);
    expect(r.targets.tp2R).toBeCloseTo((100 + 1.272 * 60 - 124) / 6);
    expect(r.targets.fractions).toEqual({ tp1: 0.5, tp2: 0.25, runner: 0.25 });
  });

  it('short: espejo exacto', () => {
    const l = planTargets({ side: 'long', entry: 124, r: 6, leg: upLeg, cfg: DEFAULT_CONFIG });
    const s = planTargets({ side: 'short', entry: K - 124, r: 6, leg: downLeg, cfg: DEFAULT_CONFIG });
    if (!l.pass || !s.pass) throw new Error('debían pasar');
    expect(s.targets.tp1).toBeCloseTo(K - l.targets.tp1);
    expect(s.targets.tp2).toBeCloseTo(K - l.targets.tp2);
    expect(s.targets.tp1R).toBeCloseTo(l.targets.tp1R);
    expect(s.targets.tp2R).toBeCloseTo(l.targets.tp2R);
  });

  it('la razón de extensión es un parámetro (1.618)', () => {
    const cfg = { ...DEFAULT_CONFIG, exits: { ...DEFAULT_CONFIG.exits, tp2ExtensionRatio: 1.618 } };
    const r = planTargets({ side: 'long', entry: 124, r: 6, leg: upLeg, cfg });
    if (!r.pass) throw new Error(r.reason);
    expect(r.targets.tp2).toBeCloseTo(100 + 1.618 * 60);
  });

  it('sin pata -> no hay objetivos', () => {
    expect(planTargets({ side: 'long', entry: 124, r: 6, leg: undefined, cfg: DEFAULT_CONFIG })).toMatchObject({ pass: false });
  });

  it('objetivo 1 que no está a favor de la entrada -> no pasa', () => {
    expect(planTargets({ side: 'long', entry: 165, r: 6, leg: upLeg, cfg: DEFAULT_CONFIG })).toMatchObject({ pass: false });
    expect(planTargets({ side: 'short', entry: 124, r: 6, leg: upLeg, cfg: DEFAULT_CONFIG })).toMatchObject({ pass: false });
  });

  it('objetivo 2 que no supera al 1 (ratio < 1) -> no pasa', () => {
    const cfg = { ...DEFAULT_CONFIG, exits: { ...DEFAULT_CONFIG.exits, tp2ExtensionRatio: 0.9 } };
    expect(planTargets({ side: 'long', entry: 124, r: 6, leg: upLeg, cfg })).toMatchObject({ pass: false });
  });

  it('fracciones que suman más de 1 es un error de configuración', () => {
    const cfg = { ...DEFAULT_CONFIG, exits: { ...DEFAULT_CONFIG.exits, tp1Fraction: 0.8, tp2Fraction: 0.4 } };
    expect(() => planTargets({ side: 'long', entry: 124, r: 6, leg: upLeg, cfg })).toThrow();
  });
});
