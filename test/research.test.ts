import { describe, expect, it } from 'vitest';
import { DEFAULT_BACKTEST } from '../src/core/backtest/engine';
import { summarize } from '../src/core/backtest/stats';
import { DEFAULT_CONFIG } from '../src/core/config';
import { atr } from '../src/core/indicators/atr';
import { runSeries, type SeriesInput, type SeriesStrategy } from '../src/core/research/series';
import { donchian, emaCross, prng, randomStrategy } from '../src/core/research/strategies';
import type { Candle, Side } from '../src/core/types';
import { HOUR, rng } from './series';

const T0 = 1_700_000_000_000;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: T0 + i * HOUR, o, h, l, c, v: 1 });
const flat = (n: number, p = 100): Candle[] => Array.from({ length: n }, (_, i) => k(i, p, p + 0.5, p - 0.5, p));
const FAR = 9e15;
const cfg = DEFAULT_CONFIG;
const free = { ...DEFAULT_BACKTEST, feeBps: 0, slippageBps: 0 };

const base = (candles: Candle[], strategy: SeriesStrategy, over: Partial<SeriesInput> = {}): SeriesInput => ({
  name: 't', candles, tf: '1h', fromT: T0, toT: FAR, strategy, cfg, bt: free,
  exits: { tp1R: 2, tp2R: 3, fractions: { tp1: 0.5, tp2: 0.25, runner: 0.25 } }, ...over,
});
const at = (idx: number, side: Side, stopDist: number): SeriesStrategy => (i) => (i === idx ? { side, stopDist } : undefined);

describe('prng', () => {
  it('determinístico, en [0,1) y sin estado (no depende del orden de las llamadas)', () => {
    expect(prng(7, 123)).toBe(prng(7, 123));
    const a = [1, 2, 3].map((x) => prng(7, x));
    const b = [3, 2, 1].map((x) => prng(7, x)).reverse();
    expect(a).toEqual(b);
    for (let x = 0; x < 2000; x++) {
      const u = prng(11, T0 + x * HOUR);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
    }
  });
  it('razonablemente uniforme y sensible a la semilla', () => {
    const xs = Array.from({ length: 20000 }, (_, x) => prng(5, T0 + x * HOUR));
    expect(xs.reduce((a, b) => a + b, 0) / xs.length).toBeCloseTo(0.5, 1);
    expect(xs.filter((u) => u < 0.1).length / xs.length).toBeCloseTo(0.1, 1);
    expect(prng(1, 99)).not.toBe(prng(2, 99));
  });
});

describe('runSeries', () => {
  // entrada en la vela 5 a 100, R = 5: tp1 = 110, tp2 = 115, stop = 95
  const up = [...flat(5), k(5, 98, 100.5, 97.5, 100), k(6, 100, 111, 100, 110), k(7, 110, 116, 109, 115), k(8, 115, 116, 114, 115), k(9, 115, 115, 99, 99.5)];

  it('entra en el cierre de la vela de la señal y registra tp1/tp2 con sus fracciones', () => {
    const r = runSeries(base(up, at(5, 'long', 5)));
    const t = r.trades[0]!;
    expect(t.entry).toBe(100);
    expect(t.stop).toBe(95);
    expect(t.r).toBe(5);
    expect(t.signalT).toBe(T0 + 5 * HOUR);
    expect(t.exits.startsWith('tp1>tp2')).toBe(true);
    expect(t.exits).toBe('tp1>tp2>breakeven');
    expect(t.grossR).toBeCloseTo(0.5 * 2 + 0.25 * 3); // el runner vuelve a la entrada: 0R
  });

  it('stop: pierde exactamente 1R bruto', () => {
    const down = [...flat(6), k(6, 100, 101, 94, 95)];
    const t = runSeries(base(down, at(5, 'long', 5))).trades[0]!;
    expect(t.grossR).toBeCloseTo(-1);
    expect(t.exits).toBe('stop');
  });

  it('el short es el espejo del long', () => {
    const K = 200;
    const m = up.map((c) => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c }));
    const l = runSeries(base(up, at(5, 'long', 5))).trades[0]!;
    const s = runSeries(base(m, at(5, 'short', 5))).trades[0]!;
    expect(s.grossR).toBeCloseTo(l.grossR, 9);
    expect(s.exits).toBe(l.exits);
  });

  it('costos: entrada + cada salida, por lado', () => {
    const down = [...flat(6), k(6, 100, 101, 94, 95)];
    const bt = { ...DEFAULT_BACKTEST, feeBps: 5, slippageBps: 5 };
    const t = runSeries(base(down, at(5, 'long', 5), { bt })).trades[0]!;
    expect(t.costR).toBeCloseTo(((100 + 95) * 0.001) / 5, 9);
    expect(t.netR).toBeCloseTo(t.grossR - t.costR, 9);
  });

  it('seguimiento de tendencia: sin objetivos, sale por la regla de la estrategia', () => {
    const ramp = [...flat(6), ...Array.from({ length: 10 }, (_, j) => k(6 + j, 100 + j * 3, 101 + j * 3, 99 + j * 3, 100 + j * 3))];
    const exitRule = (i: number) => (i === 12 ? 'regla' : undefined);
    const t = runSeries(
      base(ramp, at(5, 'long', 5), { exits: { tp1R: 1e9, tp2R: 1e9, fractions: { tp1: 0, tp2: 0, runner: 1 } }, exitRule }),
    ).trades[0]!;
    expect(t.exits).toBe('context');
    expect(t.exitT).toBe(T0 + 12 * HOUR);
    expect(t.grossR).toBeCloseTo((100 + 6 * 3 - 100) / 5); // cierre de la vela 12 = 118
  });

  it('una posición a la vez: no abre otra mientras hay una abierta', () => {
    const every: SeriesStrategy = () => ({ side: 'long', stopDist: 5 });
    const r = runSeries(base([...flat(6), k(6, 100, 101, 94, 95), ...flat(6, 95).map((c, i) => ({ ...c, t: T0 + (7 + i) * HOUR }))], every));
    // la vela 0 abre una operación que sale en la 6 (stop); las siguientes se abren después, nunca superpuestas
    const sorted = r.trades.map((t) => [t.signalT, t.exitT]);
    for (let j = 1; j < sorted.length; j++) expect(sorted[j]![0]).toBeGreaterThan(sorted[j - 1]![1]!);
  });

  it('respeta fromT y toT', () => {
    const r1 = runSeries(base(up, at(5, 'long', 5), { fromT: T0 + 6 * HOUR }));
    expect(r1.trades).toHaveLength(0);
    const r2 = runSeries(base(up, at(5, 'long', 5), { toT: T0 + 5 * HOUR })); // la vela 5 cierra en T0+6h > toT
    expect(r2.signals).toBe(0);
  });

  it('si los datos se acaban con la operación abierta, no cuenta', () => {
    const r = runSeries(base(flat(10), at(5, 'long', 5)));
    expect(r.trades).toHaveLength(0);
    expect(r.openAtEnd).toBeDefined();
  });

  it('descarta señales inválidas (stop 0, negativo o NaN)', () => {
    for (const stopDist of [0, -1, Number.NaN]) expect(runSeries(base(up, at(5, 'long', stopDist))).signals).toBe(0);
  });
});

describe('donchian', () => {
  // 25 velas laterales y una ruptura al alza en la 25
  const withBreak = [...flat(25), k(25, 100, 104, 100, 103.8), k(26, 103.8, 110, 103, 109)];

  it('entra cuando el cierre supera el máximo de las velas ANTERIORES (no el de la propia vela)', () => {
    const d = donchian(withBreak, { entry: 20, exit: 10, stopAtr: 2 });
    const aux = { candles: withBreak, atr: atr(withBreak, 14) };
    expect(d.strategy(24, aux)).toBeUndefined();
    expect(d.strategy(25, aux)).toMatchObject({ side: 'long' });
    expect(d.strategy(25, aux)!.stopDist).toBeCloseTo(2 * aux.atr[25]!);
  });

  it('un cierre IGUAL al máximo anterior no es ruptura (el borde es estricto)', () => {
    const c = [...flat(25), k(25, 100, 100.5, 99.5, 100.5)]; // el máximo de las 20 previas es 100.5
    const d = donchian(c, { entry: 20, exit: 10, stopAtr: 2 });
    expect(d.strategy(25, { candles: c, atr: atr(c, 14) })).toBeUndefined();
  });

  it('simetría: la serie espejada da la señal contraria', () => {
    const K = 200;
    const m = withBreak.map((c) => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c }));
    const d = donchian(m, { entry: 20, exit: 10, stopAtr: 2 });
    expect(d.strategy(25, { candles: m, atr: atr(m, 14) })).toMatchObject({ side: 'short' });
  });

  it('longOnly no vende', () => {
    const K = 200;
    const m = withBreak.map((c) => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c }));
    const d = donchian(m, { entry: 20, exit: 10, stopAtr: 2, longOnly: true });
    expect(d.strategy(25, { candles: m, atr: atr(m, 14) })).toBeUndefined();
  });

  it('sale cuando el cierre rompe el mínimo de las velas anteriores', () => {
    const c = [...withBreak, ...flat(12, 109).map((x, j) => ({ ...x, t: T0 + (27 + j) * HOUR })), k(39, 109, 109, 90, 91)];
    const d = donchian(c, { entry: 20, exit: 10, stopAtr: 2 });
    expect(d.exitRule(38, 'long')).toBeUndefined();
    expect(d.exitRule(39, 'long')).toBe('donchian');
  });

  it('sin look-ahead: la señal en i es la misma con la serie cortada en i', () => {
    const r = rng(3);
    let p = 100;
    const walk = Array.from({ length: 300 }, (_, i) => {
      const o = p;
      p = Math.max(1, p + (r() - 0.5) * 4);
      return k(i, o, Math.max(o, p) + r(), Math.min(o, p) - r(), p);
    });
    const full = donchian(walk, { entry: 20, exit: 10, stopAtr: 2 });
    const fa = atr(walk, 14);
    for (let i = 30; i < 300; i += 11) {
      const cut = walk.slice(0, i + 1);
      const part = donchian(cut, { entry: 20, exit: 10, stopAtr: 2 });
      const pa = atr(cut, 14);
      expect(part.strategy(i, { candles: cut, atr: pa })).toEqual(full.strategy(i, { candles: walk, atr: fa }));
      expect(part.exitRule(i, 'long')).toEqual(full.exitRule(i, 'long'));
    }
  });
});

describe('emaCross', () => {
  const closes = [...Array.from({ length: 60 }, (_, i) => 100 - i * 0.5), ...Array.from({ length: 60 }, (_, i) => 70 + i * 1.5)];
  const cs = closes.map((c, i) => k(i, c, c + 0.5, c - 0.5, c));

  it('da señal long solo en el cruce al alza, una sola vez', () => {
    const e = emaCross(cs, { fast: 10, slow: 30, stopAtr: 2 });
    const aux = { candles: cs, atr: atr(cs, 14) };
    const longs = cs.map((_, i) => e.strategy(i, aux)).map((s, i) => [i, s] as const).filter(([, s]) => s?.side === 'long');
    expect(longs).toHaveLength(1);
    expect(longs[0]![0]).toBeGreaterThan(60);
  });

  it('sale al cruzarse de vuelta', () => {
    const e = emaCross(cs, { fast: 10, slow: 30, stopAtr: 2 });
    expect(e.exitRule(100, 'long')).toBeUndefined(); // tendencia alcista: sigue adentro
    expect(e.exitRule(100, 'short')).toBe('cruce');
  });

  it('sin look-ahead (EMA causal)', () => {
    const full = emaCross(cs, { fast: 10, slow: 30, stopAtr: 2 });
    for (let i = 40; i < cs.length; i += 7) {
      const cut = cs.slice(0, i + 1);
      const part = emaCross(cut, { fast: 10, slow: 30, stopAtr: 2 });
      expect(part.strategy(i, { candles: cut, atr: atr(cut, 14) })).toEqual(full.strategy(i, { candles: cs, atr: atr(cs, 14) }));
    }
  });
});

describe('randomStrategy', () => {
  const walkOf = (n: number, seed: number): Candle[] => {
    const r = rng(seed);
    let p = 100;
    return Array.from({ length: n }, (_, i) => {
      const o = p;
      p = Math.max(1, p * (1 + (r() - 0.5) * 0.01));
      return k(i, o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p);
    });
  };
  const cs = walkOf(4000, 1);
  const aux = (dir?: (Side | null)[]) => ({ candles: cs, atr: atr(cs, 14), ...(dir ? { dir } : {}) });
  const dir: (Side | null)[] = cs.map((_, i) => (i % 3 === 0 ? null : i % 3 === 1 ? 'long' : 'short'));

  it('entra en la frecuencia pedida', () => {
    const s = randomStrategy({ p: 0.05, stopAtr: 1.5, seed: 1, mode: 'random' });
    const n = cs.reduce((a, _, i) => a + (s(i, aux()) ? 1 : 0), 0);
    expect(n / cs.length).toBeGreaterThan(0.035);
    expect(n / cs.length).toBeLessThan(0.065);
  });

  it('los tres modos entran en las MISMAS velas; aligned y counter son lados opuestos', () => {
    const m = (mode: 'aligned' | 'counter') => randomStrategy({ p: 0.2, stopAtr: 1.5, seed: 4, mode });
    for (let i = 20; i < 2000; i++) {
      const a = m('aligned')(i, aux(dir));
      const c = m('counter')(i, aux(dir));
      expect(Boolean(a)).toBe(Boolean(c));
      if (a && c) {
        expect(a.side).toBe(dir[i]);
        expect(c.side).not.toBe(a.side);
        expect(a.stopDist).toBe(c.stopDist);
      }
    }
  });

  it('sin dirección no entra (aligned/counter)', () => {
    const s = randomStrategy({ p: 1, stopAtr: 1.5, seed: 1, mode: 'aligned' });
    const i = dir.findIndex((d, j) => j > 20 && d === null);
    expect(s(i, aux(dir))).toBeUndefined();
  });
});

describe('neutralidad del motor', () => {
  it('entradas al azar sobre un camino aleatorio puro: bruto ≈ 0 (si fuera distinto, el motor tendría sesgo)', () => {
    const r = rng(42);
    let p = 1000;
    const cs = Array.from({ length: 30000 }, (_, i) => {
      const o = p;
      p = p * (1 + (r() - 0.5) * 0.01);
      return k(i, o, Math.max(o, p) * 1.0005, Math.min(o, p) * 0.9995, p);
    });
    const res = runSeries(
      base(cs, randomStrategy({ p: 0.02, stopAtr: 1.5, seed: 9, mode: 'random' }), {
        exits: { tp1R: 1.5, tp2R: 3, fractions: { tp1: 0.5, tp2: 0.25, runner: 0.25 } },
      }),
    );
    const s = summarize(res.trades);
    expect(s.n).toBeGreaterThan(300);
    expect(Math.abs(s.avgGrossR)).toBeLessThan(3 * s.seNetR + 0.02);
    expect(s.avgCostR).toBe(0);
  });
});
