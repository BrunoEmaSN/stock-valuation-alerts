import { describe, expect, it } from 'vitest';
import { clusterBootstrapMean } from '../src/core/research/bootstrap';
import { closeAt, fundingCostR, fundingCovers, type FundingEvent } from '../src/core/research/funding';
import type { SeriesAux } from '../src/core/research/series';
import { lifeDaysIn, trailingTurnoverUsd, withLiquidityGate } from '../src/core/research/universe';
import type { Candle } from '../src/core/types';
import { DAY } from './series';

const H = 3_600_000;
const H8 = 8 * H;
const ev = (rates: number[], t0 = 0): FundingEvent[] => rates.map((rate, i) => ({ t: t0 + (i + 1) * H8, rate }));

describe('fundingCostR', () => {
  const base = { entryT: 0, exitT: 10 * H8, r: 10, priceAt: () => 100 };
  it('long con tasa positiva PAGA (costo > 0); el valor es tasa × precio / R por evento', () => {
    // 3 eventos de 0,01 % con precio 100 y R = 10: 3 × 0,0001 × 100 / 10 = 0,003 R
    expect(fundingCostR({ ...base, side: 'long', events: ev([0.0001, 0.0001, 0.0001]) })).toBeCloseTo(0.003, 12);
  });
  it('short con tasa positiva COBRA (costo < 0): es el espejo exacto del long', () => {
    const e = ev([0.0001, -0.0002, 0.0003]);
    const l = fundingCostR({ ...base, side: 'long', events: e });
    const s = fundingCostR({ ...base, side: 'short', events: e });
    expect(s).toBeCloseTo(-l, 12);
    expect(l).toBeCloseTo(((0.0001 - 0.0002 + 0.0003) * 100) / 10, 12);
  });
  it('tasa negativa: el long cobra y el short paga', () => {
    expect(fundingCostR({ ...base, side: 'long', events: ev([-0.0001]) })).toBeLessThan(0);
    expect(fundingCostR({ ...base, side: 'short', events: ev([-0.0001]) })).toBeGreaterThan(0);
  });
  it('bordes: un evento en el instante de ENTRADA no se cobra; uno en el de SALIDA sí', () => {
    const e: FundingEvent[] = [{ t: 100, rate: 0.01 }, { t: 200, rate: 0.01 }, { t: 300, rate: 0.01 }];
    const one = (entryT: number, exitT: number) => fundingCostR({ side: 'long', entryT, exitT, r: 1, events: e, priceAt: () => 1 });
    expect(one(100, 300)).toBeCloseTo(0.02); // 200 y 300; el de 100 no
    expect(one(99, 300)).toBeCloseTo(0.03);
    expect(one(100, 299)).toBeCloseTo(0.01); // solo el de 200
  });
  it('usa el precio del momento del cobro y escala con 1/R', () => {
    const e: FundingEvent[] = [{ t: 10, rate: 0.001 }, { t: 20, rate: 0.001 }];
    const px = (t: number) => (t === 10 ? 100 : 300);
    expect(fundingCostR({ side: 'long', entryT: 0, exitT: 30, r: 5, events: e, priceAt: px })).toBeCloseTo((0.001 * 100 + 0.001 * 300) / 5);
    expect(fundingCostR({ side: 'long', entryT: 0, exitT: 30, r: 10, events: e, priceAt: px })).toBeCloseTo((0.001 * 100 + 0.001 * 300) / 10);
  });
  it('sin eventos o fuera de la ventana: cero', () => {
    expect(fundingCostR({ ...base, side: 'long', events: [] })).toBe(0);
    expect(fundingCostR({ ...base, side: 'long', events: [{ t: 99 * H8, rate: 1 }] })).toBe(0);
  });
});

describe('fundingCovers', () => {
  const full = Array.from({ length: 30 }, (_, i) => ({ t: (i + 1) * H8, rate: 0.0001 }));
  it('cubre una ventana interior con eventos cada 8 h', () => {
    expect(fundingCovers(full, 5 * H8 + 1, 20 * H8)).toBe(true);
  });
  it('no cubre si no hay datos', () => expect(fundingCovers([], 0, 10)).toBe(false));
  it('no cubre si el historial empieza mucho después de la entrada', () => {
    expect(fundingCovers(full, -100 * H8, 20 * H8)).toBe(false);
  });
  it('no cubre si el historial termina antes de la salida', () => {
    expect(fundingCovers(full, 2 * H8, 100 * H8)).toBe(false);
  });
  it('no cubre si hay un hueco dentro de la ventana', () => {
    const hole = full.filter((e) => e.t < 10 * H8 || e.t > 16 * H8);
    expect(fundingCovers(hole, 5 * H8 + 1, 20 * H8)).toBe(false);
  });
  it('el hueco permitido es un parámetro', () => {
    const sparse = [{ t: H8, rate: 0 }, { t: 5 * H8, rate: 0 }, { t: 9 * H8, rate: 0 }];
    expect(fundingCovers(sparse, H8, 9 * H8)).toBe(false);
    expect(fundingCovers(sparse, H8, 9 * H8, 5 * H8)).toBe(true);
  });
});

describe('closeAt', () => {
  const c = (t: number, close: number): Candle => ({ t, o: 1, h: 1, l: 1, c: close, v: 1 });
  const cs = [c(0, 10), c(DAY, 20), c(2 * DAY, 30)];
  it('devuelve el cierre de la vela que contiene el instante', () => {
    const f = closeAt(cs);
    expect(f(0)).toBe(10);
    expect(f(DAY - 1)).toBe(10);
    expect(f(DAY)).toBe(20);
    expect(f(2 * DAY + 5 * H)).toBe(30);
  });
  it('antes de la primera usa la primera; serie vacía da NaN', () => {
    expect(closeAt(cs)(-5 * DAY)).toBe(10);
    expect(closeAt([])(0)).toBeNaN();
  });
});

describe('liquidez', () => {
  const k = (i: number, c: number, v: number): Candle => ({ t: i * DAY, o: c, h: c, l: c, c, v });
  const series = (n: number, v: number): Candle[] => Array.from({ length: n }, (_, i) => k(i, 100, v));
  const aux = (candles: Candle[]): SeriesAux => ({ candles, atr: [] });
  const always = () => ({ side: 'long' as const, stopDist: 1 });

  it('promedio de volumen × cierre de las n velas que terminan en i', () => {
    expect(trailingTurnoverUsd(series(40, 1000), 39, 30)).toBe(100_000);
    expect(trailingTurnoverUsd(series(10, 1000), 9, 30)).toBeNaN();
  });
  it('la compuerta deja pasar con ≥ umbral (inclusivo) y bloquea por debajo', () => {
    const g = withLiquidityGate(always, 100_000, 30);
    expect(g(39, aux(series(40, 1000)))).toBeDefined(); // exactamente 100 000
    expect(g(39, aux(series(40, 999)))).toBeUndefined();
  });
  it('con menos historia que la ventana no pasa', () => {
    expect(withLiquidityGate(always, 1, 30)(9, aux(series(10, 1e9)))).toBeUndefined();
  });
  it('es CAUSAL: lo que pasa después de la vela i no cambia la decisión en i', () => {
    const g = withLiquidityGate(always, 100_000, 30);
    const past = series(40, 1000);
    const withFuture = [...past, ...Array.from({ length: 50 }, (_, j) => k(40 + j, 100, 1e12))];
    expect(g(39, aux(withFuture))).toEqual(g(39, aux(past)));
    const dead = [...past, ...Array.from({ length: 50 }, (_, j) => k(40 + j, 100, 0))];
    expect(g(39, aux(dead))).toBeDefined();
  });
  it('lifeDaysIn: recorta al período y usa la baja si existe', () => {
    const from = 100 * DAY;
    const to = 1000 * DAY;
    expect(lifeDaysIn({ launchMs: 0, deliveryMs: 0 }, from, to)).toBe(900);
    expect(lifeDaysIn({ launchMs: 500 * DAY, deliveryMs: 0 }, from, to)).toBe(500);
    expect(lifeDaysIn({ launchMs: 0, deliveryMs: 300 * DAY }, from, to)).toBe(200);
    expect(lifeDaysIn({ launchMs: 0, deliveryMs: 50 * DAY }, from, to)).toBe(0); // murió antes del período
    expect(lifeDaysIn({ launchMs: 2000 * DAY, deliveryMs: 0 }, from, to)).toBe(0); // nació después
  });
});

describe('clusterBootstrapMean', () => {
  it('es determinista: misma semilla, mismo resultado; otra semilla, otro valor', () => {
    const g = [[1, 2, 3], [4, 5], [-1, 0]];
    expect(clusterBootstrapMean(g, 500, 7)).toEqual(clusterBootstrapMean(g, 500, 7));
    expect(clusterBootstrapMean(g, 500, 8).lo).not.toBe(clusterBootstrapMean(g, 500, 7).lo);
  });
  it('datos constantes: intervalo de ancho cero', () => {
    const r = clusterBootstrapMean([[2, 2], [2], [2, 2, 2]], 200, 1);
    expect(r).toMatchObject({ n: 6, mean: 2, lo: 2, hi: 2, pLe0: 0 });
  });
  it('todo positivo en todos los clústeres: el IC excluye el cero', () => {
    const g = Array.from({ length: 12 }, (_, i) => [1 + i * 0.01, 1.2, 0.9, 1.1]);
    const r = clusterBootstrapMean(g, 1000, 3);
    expect(r.lo).toBeGreaterThan(0);
    expect(r.pLe0).toBe(0);
  });
  it('con efecto de clúster fuerte el IC es MÁS ancho que remuestrear operaciones sueltas (y puede incluir el cero)', () => {
    // 3 símbolos "buenos" y 3 "malos": dentro de cada uno casi no hay variación, entre ellos sí
    const g = [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
    const cl = clusterBootstrapMean(g, 2000, 5);
    const naive = clusterBootstrapMean([g.flat()], 2000, 5); // un solo clúster = bootstrap de operaciones sueltas
    expect(cl.hi - cl.lo).toBeGreaterThan(1.5 * (naive.hi - naive.lo));
    expect(cl.lo).toBeLessThan(0);
    expect(cl.hi).toBeGreaterThan(0);
  });
  it('sin datos: NaN, no excepción; ignora clústeres vacíos', () => {
    expect(clusterBootstrapMean([], 10, 1).mean).toBeNaN();
    expect(clusterBootstrapMean([[], []], 10, 1).n).toBe(0);
    expect(clusterBootstrapMean([[], [3]], 10, 1).mean).toBe(3);
  });
});
