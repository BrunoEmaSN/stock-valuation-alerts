import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { episodeEnd } from '../src/core/trend/episode';
import type { Candle } from '../src/core/types';
import { DAY } from './series';

const T0 = 1_700_000_000_000;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: T0 + i * DAY, o, h, l, c, v: 1 });
const K = 400;
const reflect = (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const flat = (n: number, from = 0): Candle[] => Array.from({ length: n }, (_, i) => k(from + i, 200, 201, 199, 200));

// señal long en la vela 30 (cierre 205), stop 190; el mínimo de 20 días es 199
const sigT = T0 + 30 * DAY;
const base = (): Candle[] => [...flat(30), k(30, 201, 206, 201, 205)];
const long = { side: 'long' as const, candleT: sigT, stop: 190 };
const short = { side: 'short' as const, candleT: sigT, stop: K - 190 };

describe('episodeEnd: ¿terminó la tendencia que originó la señal?', () => {
  it('sigue viva si ninguna vela posterior toca el stop ni rompe el canal de salida', () => {
    const c = [...base(), k(31, 205, 210, 203, 208), k(32, 208, 212, 206, 211)];
    expect(episodeEnd(c, long, DEFAULT_CONFIG)).toBeUndefined();
  });
  it('sin velas posteriores: sigue viva', () => {
    expect(episodeEnd(base(), long, DEFAULT_CONFIG)).toBeUndefined();
  });
  it('termina por STOP si una vela posterior toca el stop (aunque cierre arriba); el borde es inclusivo', () => {
    expect(episodeEnd([...base(), k(31, 205, 206, 190, 204)], long, DEFAULT_CONFIG)).toBe('stop');
    expect(episodeEnd([...base(), k(31, 205, 206, 190.01, 204)], long, DEFAULT_CONFIG)).toBeUndefined();
  });
  it('termina por SALIDA si una vela posterior cierra rompiendo el mínimo de 20 días (estricto)', () => {
    expect(episodeEnd([...base(), k(31, 205, 205, 198, 198.9)], long, DEFAULT_CONFIG)).toBe('exit');
    expect(episodeEnd([...base(), k(31, 205, 205, 198, 199)], long, DEFAULT_CONFIG)).toBeUndefined(); // igual al mínimo no rompe
  });
  it('si en la misma vela toca el stop Y rompe el canal, gana el stop (criterio del backtest)', () => {
    expect(episodeEnd([...base(), k(31, 205, 205, 185, 186)], long, DEFAULT_CONFIG)).toBe('stop');
  });
  it('mira SOLO velas posteriores a la señal: la propia vela de entrada nunca termina el episodio', () => {
    const c = [...flat(30), k(30, 201, 206, 185, 205)]; // la vela de la señal toca 185 < stop
    expect(episodeEnd(c, long, DEFAULT_CONFIG)).toBeUndefined();
  });
  it('señal fuera de la ventana de velas: no se puede saber => terminada', () => {
    expect(episodeEnd(base(), { ...long, candleT: T0 - 5 * DAY }, DEFAULT_CONFIG)).toBe('sin-datos');
  });
  it('SHORT: el espejo exacto de cada caso', () => {
    const m = (c: Candle[]) => c.map(reflect);
    expect(episodeEnd(m([...base(), k(31, 205, 210, 203, 208)]), short, DEFAULT_CONFIG)).toBeUndefined();
    expect(episodeEnd(m([...base(), k(31, 205, 206, 190, 204)]), short, DEFAULT_CONFIG)).toBe('stop');
    expect(episodeEnd(m([...base(), k(31, 205, 206, 190.01, 204)]), short, DEFAULT_CONFIG)).toBeUndefined();
    expect(episodeEnd(m([...base(), k(31, 205, 205, 198, 198.9)]), short, DEFAULT_CONFIG)).toBe('exit');
    expect(episodeEnd(m([...base(), k(31, 205, 205, 198, 199)]), short, DEFAULT_CONFIG)).toBeUndefined();
    expect(episodeEnd(m([...base(), k(31, 205, 205, 185, 186)]), short, DEFAULT_CONFIG)).toBe('stop');
  });
  it('el período de salida es un parámetro', () => {
    // un mínimo reciente más bajo (195) dentro de 5 días: con exitPeriod 5 el cierre 196 no rompe; con 20 sí rompe el mínimo (195)? no: 196>195
    const c = [...flat(25), k(25, 200, 201, 195, 200), ...flat(4, 26), k(30, 201, 206, 201, 205), k(31, 205, 205, 197, 197.5)];
    expect(episodeEnd(c, long, { ...DEFAULT_CONFIG, trend: { ...DEFAULT_CONFIG.trend, exitPeriod: 20 } })).toBeUndefined(); // mínimo de 20 días = 195
    expect(episodeEnd(c, long, { ...DEFAULT_CONFIG, trend: { ...DEFAULT_CONFIG.trend, exitPeriod: 3 } })).toBe('exit'); // mínimo de 3 días = 199
  });
});
