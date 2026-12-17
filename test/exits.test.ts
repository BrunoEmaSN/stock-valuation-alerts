import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { openPosition, simulateTrade, stepPosition, type Position, type StepContext, type TradeSpec } from '../src/core/exits/manage';
import type { Candle } from '../src/core/types';
import { M15, candlesFromCloses, path, rng } from './series';

const K = 200;
const spec: TradeSpec = { side: 'long', entry: 100, stop: 95, r: 5, tp1: 110, tp2: 120, fractions: { tp1: 0.5, tp2: 0.25, runner: 0.25 } };
const mirrorSpec = (s: TradeSpec): TradeSpec => ({
  ...s, side: 'short', entry: K - s.entry, stop: K - s.stop, tp1: K - s.tp1, tp2: K - s.tp2,
});
const reflect = (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const k = (o: number, h: number, l: number, c: number, t = 0): Candle => ({ t, o, h, l, c, v: 1 });
const cfg = DEFAULT_CONFIG;
const noTrail: StepContext = { ema: 0 }; // cierre nunca bajo la EMA: el trailing no actúa
const run = (pos: Position, candles: Candle[], ctxs: StepContext[] = []) =>
  candles.reduce((p, c, i) => stepPosition(p, c, ctxs[i] ?? noTrail, cfg), pos);
const sumFractions = (p: Position) => p.fills.reduce((a, f) => a + f.fraction, 0) + p.open.tp1 + p.open.tp2 + p.open.runner;

describe('gestión de la posición — long', () => {
  it('stop: cierra todo en el stop y pierde exactamente 1R', () => {
    const p = run(openPosition(spec), [k(100, 101, 94, 96)]);
    expect(p.closed).toBe(true);
    expect(p.realizedR).toBeCloseTo(-1);
    expect(p.fills).toHaveLength(3);
    expect(p.fills.every((f) => f.reason === 'stop' && f.price === 95)).toBe(true);
  });

  it('gap por debajo del stop: se rellena en la apertura (peor que −1R)', () => {
    const p = run(openPosition(spec), [k(92, 93, 90, 91)]);
    expect(p.realizedR).toBeCloseTo((92 - 100) / 5);
    expect(p.fills[0]?.price).toBe(92);
  });

  it('camino completo: tp1 (50%) -> tp2 (25%) -> trailing (25%) = +2.25R', () => {
    const p = run(
      openPosition(spec),
      [k(100, 111, 101, 108), k(108, 121, 106, 118), k(118, 119, 104, 105)],
      [noTrail, noTrail, { ema: 107 }],
    );
    expect(p.closed).toBe(true);
    expect(p.fills.map((f) => f.reason)).toEqual(['tp1', 'tp2', 'trail']);
    expect(p.fills.map((f) => f.r)).toEqual([expect.closeTo(1), expect.closeTo(1), expect.closeTo(0.25)]);
    expect(p.realizedR).toBeCloseTo(2.25);
  });

  it('tras el objetivo 1 el stop pasa a la entrada; si vuelve, sale en 0R sobre el resto (+1R total)', () => {
    const p = run(openPosition(spec), [k(100, 111, 101, 108), k(108, 109, 99, 100)]);
    expect(p.fills.map((f) => f.reason)).toEqual(['tp1', 'breakeven', 'breakeven']);
    expect(p.realizedR).toBeCloseTo(1);
    expect(p.closed).toBe(true);
  });

  it('el breakeven rige desde la vela SIGUIENTE al objetivo 1 (no en la misma vela)', () => {
    const p = stepPosition(openPosition(spec), k(100, 111, 99, 108), noTrail, cfg);
    expect(p.closed).toBe(false);
    expect(p.currentStop).toBe(100);
    expect(p.fills.map((f) => f.reason)).toEqual(['tp1']);
  });

  it('una vela que toca stop y objetivo a la vez: gana el stop (conservador)', () => {
    const p = run(openPosition(spec), [k(100, 112, 94, 100)]);
    expect(p.realizedR).toBeCloseTo(-1);
    expect(p.fills.every((f) => f.reason === 'stop')).toBe(true);
  });

  it('con breakevenAfterTp1 desactivado el stop no se mueve', () => {
    const off = { ...cfg, exits: { ...cfg.exits, breakevenAfterTp1: false } };
    const p = stepPosition(openPosition(spec), k(100, 111, 101, 108), noTrail, off);
    expect(p.currentStop).toBe(95);
  });

  it('el trailing no actúa antes del objetivo 1', () => {
    const p = run(openPosition(spec), [k(100, 103, 98, 99)], [{ ema: 105 }]);
    expect(p.closed).toBe(false);
    expect(p.fills).toHaveLength(0);
  });

  it('el trailing solo cierra el runner; tp2 sigue abierto', () => {
    const p = run(openPosition(spec), [k(100, 111, 101, 108), k(108, 109, 106, 106)], [noTrail, { ema: 107 }]);
    expect(p.fills.map((f) => f.reason)).toEqual(['tp1', 'trail']);
    expect(p.open).toMatchObject({ tp1: 0, tp2: 0.25, runner: 0 });
    expect(p.closed).toBe(false);
  });

  it('EMA todavía NaN: el trailing no actúa', () => {
    const p = run(openPosition(spec), [k(100, 111, 101, 108), k(108, 109, 106, 106)], [noTrail, { ema: Number.NaN }]);
    expect(p.open.runner).toBe(0.25);
  });

  it('salida por tiempo: al llegar a maxHoldBars cierra todo al cierre de la vela', () => {
    const c3 = { ...cfg, exits: { ...cfg.exits, maxHoldBars: 3 } };
    let p = openPosition(spec);
    for (let i = 0; i < 2; i++) p = stepPosition(p, k(100, 102, 98, 101), noTrail, c3);
    expect(p.closed).toBe(false); // con 2 velas todavía no vence
    p = stepPosition(p, k(100, 102, 98, 101), noTrail, c3);
    expect(p.closed).toBe(true);
    expect(p.fills.every((f) => f.reason === 'time' && f.price === 101)).toBe(true);
    expect(p.realizedR).toBeCloseTo(0.2);
  });

  it('salida por contexto: cierra todo al cierre de la vela', () => {
    const p = run(openPosition(spec), [k(100, 103, 98, 102)], [{ ema: 0, contextExit: 'dirección invalidada' }]);
    expect(p.closed).toBe(true);
    expect(p.fills.every((f) => f.reason === 'context')).toBe(true);
    expect(p.realizedR).toBeCloseTo(0.4);
  });

  it('una posición cerrada no cambia', () => {
    const p = run(openPosition(spec), [k(100, 101, 94, 96)]);
    expect(stepPosition(p, k(96, 200, 1, 150), noTrail, cfg)).toBe(p);
  });

  it('invariantes: las fracciones suman 1 y realizedR = suma de los cierres', () => {
    const p = run(openPosition(spec), [k(100, 111, 101, 108), k(108, 121, 106, 118), k(118, 119, 104, 105)], [noTrail, noTrail, { ema: 107 }]);
    expect(sumFractions(p)).toBeCloseTo(1);
    expect(p.fills.reduce((a, f) => a + f.r, 0)).toBeCloseTo(p.realizedR);
  });
});

describe('gestión de la posición — short (espejo)', () => {
  it('el mismo camino completo, reflejado, da el mismo resultado', () => {
    const long = [k(100, 111, 101, 108), k(108, 121, 106, 118), k(118, 119, 104, 105)];
    const l = run(openPosition(spec), long, [noTrail, noTrail, { ema: 107 }]);
    const s = run(openPosition(mirrorSpec(spec)), long.map(reflect), [{ ema: K }, { ema: K }, { ema: K - 107 }]);
    expect(s.realizedR).toBeCloseTo(l.realizedR);
    expect(s.fills.map((f) => f.reason)).toEqual(l.fills.map((f) => f.reason));
    expect(s.fills.map((f) => f.price)).toEqual(l.fills.map((f) => K - f.price));
  });

  it('stop del short: pierde 1R; con gap, el relleno es la apertura', () => {
    const a = run(openPosition(mirrorSpec(spec)), [reflect(k(100, 101, 94, 96))], [{ ema: K }]);
    expect(a.realizedR).toBeCloseTo(-1);
    const b = run(openPosition(mirrorSpec(spec)), [reflect(k(92, 93, 90, 91))], [{ ema: K }]);
    expect(b.realizedR).toBeCloseTo(-1.6);
  });
});

describe('simulateTrade', () => {
  const closes = path([[0, 100], [40, 100], [80, 125], [120, 118], [160, 90]], 0.8);
  const candles = candlesFromCloses(closes, { stepMs: M15, rangePct: 0.004 });
  const trade: TradeSpec = { ...spec, entry: 100, stop: 95, tp1: 110, tp2: 120 };

  it('recorre desde la vela siguiente a la entrada y termina cerrada con los datos de la serie', () => {
    const p = simulateTrade({ spec: trade, candles, entryIndex: 40, cfg });
    expect(p.closed).toBe(true);
    expect(sumFractions(p)).toBeCloseTo(1);
    expect(p.fills[0]?.reason).toBe('tp1');
  });

  it('si los datos se acaban antes de cerrar, la posición queda abierta', () => {
    const p = simulateTrade({ spec: trade, candles: candles.slice(0, 50), entryIndex: 40, cfg });
    expect(p.closed).toBe(false);
  });

  it('SIN LOOK-AHEAD: simular sobre un prefijo da los mismos cierres que sobre la serie completa hasta ese punto', () => {
    const rand = rng(7);
    const noisy = candlesFromCloses(closes.map((c) => c + (rand() - 0.5) * 3), { stepMs: M15, rangePct: 0.004 });
    const full = simulateTrade({ spec: trade, candles: noisy, entryIndex: 40, cfg });
    for (let cut = 45; cut < noisy.length; cut += 7) {
      const part = simulateTrade({ spec: trade, candles: noisy.slice(0, cut), entryIndex: 40, cfg });
      const tCut = (noisy[cut - 1] as Candle).t;
      expect(part.fills).toEqual(full.fills.filter((f) => f.t <= tCut));
    }
  });

  it('contextExit(i) corta la operación en esa vela', () => {
    const p = simulateTrade({ spec: trade, candles, entryIndex: 40, cfg, contextExit: (i) => (i === 42 ? 'contexto' : undefined) });
    expect(p.closed).toBe(true);
    expect(p.fills.every((f) => f.reason === 'context' || f.reason === 'tp1')).toBe(true);
  });
});
