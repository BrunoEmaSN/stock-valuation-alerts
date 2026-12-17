import { describe, expect, it } from 'vitest';
import { atr, trueRange } from '../src/core/indicators/atr';
import { fibExtension, fibRetracement, lastImpulseLeg } from '../src/core/indicators/fib';
import { ema, sma } from '../src/core/indicators/ma';
import { pivots } from '../src/core/indicators/pivots';
import { zigzag, type Swing } from '../src/core/indicators/zigzag';
import type { Candle } from '../src/core/types';
import { M15, candlesFromCloses, path, rng } from './series';

const hl = (h: number, l: number, i = 0): Candle => ({ t: i, o: (h + l) / 2, h, l, c: (h + l) / 2, v: 1 });

describe('sma / ema', () => {
  it('sma con valores conocidos', () => {
    const r = sma([1, 2, 3, 4], 2);
    expect(r[0]).toBeNaN();
    expect(r.slice(1)).toEqual([1.5, 2.5, 3.5]);
  });
  it('ema sembrada con la SMA inicial', () => {
    const r = ema([1, 2, 3, 4, 5], 3); // seed 2, k = 0.5
    expect(r[0]).toBeNaN();
    expect(r[1]).toBeNaN();
    expect(r.slice(2)).toEqual([2, 3, 4]);
  });
  it('no calcula con datos insuficientes', () => {
    expect(ema([1, 2], 3).every(Number.isNaN)).toBe(true);
    expect(sma([1, 2], 3).every(Number.isNaN)).toBe(true);
  });
  it('la ema de un prefijo coincide con el prefijo de la ema (sin look-ahead)', () => {
    const r = rng(7);
    const v = Array.from({ length: 300 }, () => 100 + r() * 10);
    expect(ema(v.slice(0, 200), 20)).toEqual(ema(v, 20).slice(0, 200));
  });
});

describe('atr', () => {
  it('rango verdadero considera el gap contra el cierre previo', () => {
    expect(trueRange(hl(16, 14), 10)).toBe(6);
    expect(trueRange(hl(11, 9), 10)).toBe(2);
  });
  it('Wilder con valores conocidos', () => {
    const c: Candle[] = [
      { t: 0, o: 10, h: 11, l: 9, c: 10, v: 1 },
      { t: 1, o: 10, h: 11, l: 9, c: 10, v: 1 }, // TR 2
      { t: 2, o: 15, h: 16, l: 14, c: 15, v: 1 }, // TR 6 (gap)
      { t: 3, o: 15, h: 16, l: 14, c: 15, v: 1 }, // TR 2
    ];
    const r = atr(c, 2);
    expect(r[0]).toBeNaN();
    expect(r[1]).toBeNaN();
    expect(r[2]).toBe(4); // (2 + 6) / 2
    expect(r[3]).toBe(3); // (4 * 1 + 2) / 2
  });
  it('constante cuando el rango es constante', () => {
    const c = Array.from({ length: 30 }, (_, i) => ({ t: i, o: 10, h: 11, l: 9, c: 10, v: 1 }));
    expect(atr(c, 14)[29]).toBeCloseTo(2, 10);
  });
});

describe('pivots', () => {
  it('detecta pivote alto y bajo con side=2', () => {
    const c = [hl(2, 1), hl(3, 2), hl(6, 5), hl(3, 2), hl(2, 1), hl(3, 2), hl(2.5, 0.5), hl(3, 2), hl(4, 3)];
    const p = pivots(c, 2);
    expect(p).toContainEqual({ i: 2, price: 6, kind: 'high' });
    expect(p).toContainEqual({ i: 6, price: 0.5, kind: 'low' });
  });
  it('no confirma pivotes en las últimas `side` velas (sin look-ahead)', () => {
    const c = [hl(1, 0), hl(2, 1), hl(3, 2), hl(4, 3), hl(9, 8)]; // máximo en la última vela
    expect(pivots(c, 2).filter((p) => p.kind === 'high')).toEqual([]);
  });
  it('los pivotes de un prefijo son un subconjunto estable de los de la serie completa', () => {
    const r = rng(11);
    const c = candlesFromCloses(Array.from({ length: 400 }, () => 100 + r() * 20), { stepMs: M15, rangePct: 0.01 });
    const side = 3;
    for (const cut of [120, 250, 399]) {
      const prefix = pivots(c.slice(0, cut), side);
      const full = pivots(c, side).filter((p) => p.i <= cut - 1 - side);
      expect(prefix).toEqual(full);
    }
  });
});

describe('zigzag', () => {
  const closes = path([[0, 100], [20, 120], [40, 100], [60, 120]]);
  const c = candlesFromCloses(closes, { stepMs: M15, rangePct: 0.002 });
  const flatAtr = c.map(() => 2);

  it('alterna swings y los ubica en los extremos', () => {
    const s = zigzag(c, flatAtr, 3); // umbral 6
    expect(s.map((x) => x.kind)).toEqual(['low', 'high', 'low']);
    expect(s[1]?.i).toBe(20);
    expect(s[2]?.i).toBe(40);
  });
  it('cada swing se confirma estrictamente después de su extremo', () => {
    for (const s of zigzag(c, flatAtr, 3)) expect(s.confirmedAt).toBeGreaterThan(s.i);
  });
  it('NO usa el futuro: los swings de un prefijo son los de la serie completa confirmados hasta ahí', () => {
    const r = rng(3);
    let p = 100;
    const walk = Array.from({ length: 700 }, () => (p += (r() - 0.5) * 4));
    const cs = candlesFromCloses(walk, { stepMs: M15, rangePct: 0.003 });
    const a = atr(cs, 14);
    const full = zigzag(cs, a, 3);
    expect(full.length).toBeGreaterThan(3);
    for (const cut of [200, 350, 520]) {
      const prefix = zigzag(cs.slice(0, cut), a.slice(0, cut), 3);
      expect(prefix).toEqual(full.filter((s) => s.confirmedAt <= cut - 1));
    }
  });
  it('no devuelve la pata en curso', () => {
    const rising = candlesFromCloses(path([[0, 100], [30, 130]]), { stepMs: M15, rangePct: 0.002 });
    const s = zigzag(rising, rising.map(() => 2), 3);
    expect(s.every((x) => x.kind === 'low')).toBe(true); // solo el piso inicial; el máximo sigue abierto
  });
});

describe('fibonacci', () => {
  const sw = (kind: 'high' | 'low', price: number, i: number): Swing => ({ kind, price, i, confirmedAt: i + 5 });
  const up = { from: sw('low', 100, 0), to: sw('high', 200, 10) };
  const down = { from: sw('high', 200, 0), to: sw('low', 100, 10) };

  it('retroceso de una pata alcista', () => {
    expect(fibRetracement(up, 0.5)).toBeCloseTo(150, 10);
    expect(fibRetracement(up, 0.618)).toBeCloseTo(138.2, 10);
  });
  it('retroceso de una pata bajista', () => {
    expect(fibRetracement(down, 0.618)).toBeCloseTo(161.8, 10);
  });
  it('extensión 1.272 proyecta desde el origen de la pata', () => {
    expect(fibExtension(up, 1.272)).toBeCloseTo(227.2, 10);
    expect(fibExtension(down, 1.272)).toBeCloseTo(72.8, 10);
  });
  it('lastImpulseLeg elige la pata a favor de la dirección', () => {
    const swings = [sw('low', 100, 0), sw('high', 200, 10), sw('low', 150, 20)];
    expect(lastImpulseLeg(swings, 'long')).toEqual(up);
    expect(lastImpulseLeg(swings, 'short')).toEqual({ from: swings[1], to: swings[2] });
    expect(lastImpulseLeg([sw('low', 100, 0)], 'long')).toBeUndefined();
  });
});
