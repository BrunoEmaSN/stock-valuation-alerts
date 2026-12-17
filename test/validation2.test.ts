import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { atr } from '../src/core/indicators/atr';
import type { FundingEvent } from '../src/core/research/funding';
import { PROTOCOL_CRITERIA, dist, evaluateCriteria, netWithFunding, runValidation, verdict, type SymbolRun, type ValTrade } from '../src/core/research/validation';
import type { Candle } from '../src/core/types';
import { DAY, rng } from './series';

const H8 = 8 * 3_600_000;
const D0 = Math.floor(1_600_000_000_000 / DAY) * DAY;
const k = (i: number, o: number, h: number, l: number, c: number, v = 1_000_000): Candle => ({ t: D0 + i * DAY, o, h, l, c, v });
const flat = (n: number, v = 1_000_000): Candle[] => Array.from({ length: n }, (_, i) => k(i, 200, 201, 199, 200, v));
const OPTS = { fromT: D0, cfg: DEFAULT_CONFIG, gateUsd: 20_000_000, gateDays: 30 };

// 90 velas laterales, ruptura alcista en la 90 (cierre 205), sube hasta la 100 y en la 101 cae por debajo del mínimo de 20 días
const trendUp = (): Candle[] => {
  const c = flat(90);
  c.push(k(90, 201, 206, 201, 205));
  for (let i = 91; i <= 100; i++) c.push(k(i, 205 + (i - 90), 207 + (i - 90), 204 + (i - 90), 206 + (i - 90)));
  c.push(k(101, 216, 216, 190, 192)); // cierra bajo el mínimo de 20 días (199): sale (toca también el stop de ~2 ATR)
  return c;
};
const events = (from: number, to: number, rate: number): FundingEvent[] => {
  const e: FundingEvent[] = [];
  for (let t = Math.ceil(from / H8) * H8; t <= to; t += H8) e.push({ t, rate });
  return e;
};
const sym = (o: Partial<SymbolRun> & { candles: Candle[] }): SymbolRun => ({ symbol: 'AAA-USDT-PERP', status: 'Trading', deliveryMs: 0, ...o });

describe('runValidation', () => {
  it('genera la operación, ubica entrada/salida y calcula el funding con la fórmula del protocolo', () => {
    const c = trendUp();
    const funding = events(D0 - 5 * DAY, D0 + 200 * DAY, 0.0001);
    const t = runValidation([sym({ candles: c, funding })], OPTS);
    expect(t).toHaveLength(1);
    const x = t[0]!;
    expect(x).toMatchObject({ side: 'long', status: 'Trading', covered: true, forced: false });
    expect(x.entryT).toBe(D0 + 91 * DAY); // cierre de la vela 90
    // funding esperado, calculado por separado: cada evento entre entrada y salida cuesta tasa × cierre del día / R,
    // con R = 2 ATR del día de la señal (cfg.trend.stopAtr = 2)
    const R = 2 * (atr(c, 14)[90] as number);
    const inWin = funding.filter((e) => e.t > x.entryT && e.t <= x.exitT);
    expect(inWin.length).toBeGreaterThan(20);
    const priceAt = (t: number) => (c.filter((q) => q.t <= t).pop() as Candle).c;
    const expected = inWin.reduce((a, e) => a + (0.0001 * priceAt(e.t)) / R, 0);
    expect(x.fundingR).toBeCloseTo(expected, 9);
    expect(x.netR - x.fundingR).toBeCloseTo(netWithFunding(x, 'excluir'), 12);
  });

  it('el short es el espejo: misma serie reflejada, mismo costo de funding pero de signo contrario', () => {
    const K = 400;
    const mirror = (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
    const funding = events(D0 - 5 * DAY, D0 + 200 * DAY, 0.0001);
    const L = runValidation([sym({ candles: trendUp(), funding })], OPTS)[0]!;
    const S = runValidation([sym({ candles: trendUp().map(mirror), funding })], OPTS)[0]!;
    expect(S.side).toBe('short');
    expect(Math.sign(S.fundingR)).toBe(-Math.sign(L.fundingR)); // el short cobra con tasa positiva
  });

  it('la compuerta de liquidez bloquea símbolos que no llegan al umbral', () => {
    const c = trendUp().map((x) => ({ ...x, v: 1 }));
    expect(runValidation([sym({ candles: c })], OPTS)).toEqual([]);
  });

  it('sin funding descargado: la operación existe pero queda "sin cobertura" (NaN), no con funding 0', () => {
    const x = runValidation([sym({ candles: trendUp() })], OPTS)[0]!;
    expect(x.covered).toBe(false);
    expect(x.fundingR).toBeNaN();
    expect(netWithFunding(x, 'excluir')).toBeNaN();
    expect(netWithFunding(x, 'cero')).toBe(x.netR);
  });

  it('funding con un hueco dentro de la operación: no cubre', () => {
    const funding = events(D0 - 5 * DAY, D0 + 200 * DAY, 0.0001).filter((e) => e.t < D0 + 95 * DAY || e.t > D0 + 99 * DAY);
    expect(runValidation([sym({ candles: trendUp(), funding })], OPTS)[0]!.covered).toBe(false);
  });

  it('posición abierta al final: se DESCARTA en contratos vivos y se CIERRA a la fuerza en los dados de baja', () => {
    const open = trendUp().slice(0, 100); // sigue en tendencia al acabarse los datos
    expect(runValidation([sym({ candles: open })], OPTS)).toEqual([]);
    const dead = runValidation([sym({ candles: open, status: 'Closed', deliveryMs: open[99]!.t + DAY })], OPTS);
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ forced: true, status: 'Closed' });
  });

  it('dado de baja: el funding se corta en la fecha de baja y aun así cubre', () => {
    const open = trendUp().slice(0, 100);
    const delivery = open[99]!.t + 12 * 3_600_000; // la baja ocurre a mitad de la última vela
    const funding = events(D0 - 5 * DAY, delivery, 0.0001);
    const x = runValidation([sym({ candles: open, status: 'Closed', deliveryMs: delivery, funding })], OPTS)[0]!;
    expect(x.covered).toBe(true);
    expect(Number.isFinite(x.fundingR)).toBe(true);
  });

  it('el nulo (entradas al azar) es determinista con la misma semilla y respeta la compuerta', () => {
    const r = rng(9);
    let p = 200;
    const c = Array.from({ length: 700 }, (_, i) => {
      const o = p;
      p = Math.max(5, p * (1 + (r() - 0.5) * 0.08));
      return k(i, o, Math.max(o, p) * 1.01, Math.min(o, p) * 0.99, p);
    });
    const a = runValidation([sym({ candles: c })], { ...OPTS, entries: 'random', seed: 3 });
    const b = runValidation([sym({ candles: c })], { ...OPTS, entries: 'random', seed: 3 });
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
    expect(runValidation([sym({ candles: c.map((x) => ({ ...x, v: 1 })) })], { ...OPTS, entries: 'random', seed: 3 })).toEqual([]);
  });

  it('los parámetros salen de cfg.trend (no hay números mágicos en el motor)', () => {
    const wide = { ...DEFAULT_CONFIG, trend: { ...DEFAULT_CONFIG.trend, entryPeriod: 300 } };
    expect(runValidation([sym({ candles: trendUp() })], { ...OPTS, cfg: wide })).toEqual([]);
  });
});

describe('dist', () => {
  it('media, mediana, total, aciertos y media sin el 1 % mejor', () => {
    const d = dist([-1, -1, -1, 5]);
    expect(d).toMatchObject({ n: 4, mean: 0.5, median: -1, total: 2, winRate: 0.25 });
    expect(d.meanWithoutTop1pct).toBe(-1); // saca la mejor (al menos 1)
  });
  it('ignora NaN y soporta vacío', () => {
    expect(dist([1, Number.NaN, 3]).n).toBe(2);
    expect(dist([]).mean).toBeNaN();
  });
  it('con n grande saca ceil(1 %) operaciones', () => {
    const xs = [...Array(199).fill(0), 1000]; // n=200 → saca 2: el 1000 y un 0
    expect(dist(xs).meanWithoutTop1pct).toBe(0);
  });
});

describe('criterios del protocolo', () => {
  const FAST = { ...PROTOCOL_CRITERIA, reps: 400 };
  const T = (symbol: string, year: number, netR: number, o: Partial<ValTrade> = {}): ValTrade => ({
    symbol, status: 'Trading', side: 'long', entryT: Date.UTC(year, 5, 1), exitT: Date.UTC(year, 6, 1), netR, fundingR: 0, covered: true, forced: false, ...o,
  });
  const make = (symbols: number, perYear: number, f: (s: number, y: number, j: number) => number, years = [2021, 2022, 2023, 2024, 2025]): ValTrade[] =>
    Array.from({ length: symbols }, (_, s) => years.flatMap((y) => Array.from({ length: perYear }, (_, j) => T(`S${s}`, y, f(s, y, j))))).flat();

  it('los valores del protocolo están fijados (cambiarlos después de ver resultados rompe este test)', () => {
    expect(PROTOCOL_CRITERIA).toMatchObject({ years: [2021, 2022, 2023, 2024, 2025], minTradesPerSymbol: 5, minYearsPositive: 3, minShare: 0.5 });
  });

  it('todo claramente positivo: pasa S1, S2, S3 y el veredicto', () => {
    const t = make(12, 2, (s, y, j) => 0.5 + 0.1 * j + s * 0.01);
    const r = evaluateCriteria(t, 'excluir', FAST);
    expect(r.s1.pass && r.s2.pass && r.s3.pass).toBe(true);
    expect(verdict(t, FAST).validated).toBe(true);
  });
  it('todo negativo: no pasa nada', () => {
    const r = evaluateCriteria(make(12, 2, () => -0.3), 'excluir', FAST);
    expect(r).toMatchObject({ all: false });
    expect(r.s1.pass).toBe(false);
    expect(r.s2.pass).toBe(false);
    expect(r.s3.pass).toBe(false);
  });
  it('S1 exige que el límite INFERIOR del IC sea > 0: media positiva pero dispersa entre símbolos no alcanza', () => {
    // 3 símbolos muy buenos y 9 malos pero que suman media > 0 por una cola enorme
    const t = make(12, 2, (s) => (s < 3 ? 6 : -0.4));
    const r = evaluateCriteria(t, 'excluir', FAST);
    expect(r.s1.ci.mean).toBeGreaterThan(0);
    expect(r.s1.ci.lo).toBeLessThan(0);
    expect(r.s1.pass).toBe(false);
  });
  it('S2: pocos símbolos positivos falla aunque la media sea positiva; el borde 50 % pasa', () => {
    const few = evaluateCriteria(make(10, 2, (s) => (s < 3 ? 9 : -0.1)), 'excluir', FAST);
    expect(few.s1.ci.mean).toBeGreaterThan(0);
    expect(few.s2).toMatchObject({ pass: false, symbols: 10, positive: 3 });
    const half = evaluateCriteria(make(10, 2, (s) => (s < 5 ? 1 : -1)), 'excluir', FAST);
    expect(half.s2).toMatchObject({ pass: true, share: 0.5 });
  });
  it('S2: los símbolos con menos de 5 operaciones no cuentan', () => {
    const t = [...make(4, 2, () => 1), ...make(1, 1, () => -1, [2021]).map((x) => ({ ...x, symbol: 'POCO' }))];
    expect(evaluateCriteria(t, 'excluir', FAST).s2.symbols).toBe(4);
  });
  it('S3: 2 años positivos no alcanza; 3 sí (borde); un año sin operaciones no cuenta como positivo', () => {
    const f = (pos: number[]) => make(8, 2, (_s, y) => (pos.includes(y) ? 1 : -1));
    expect(evaluateCriteria(f([2021, 2022]), 'excluir', FAST).s3).toMatchObject({ pass: false, yearsPositive: 2 });
    expect(evaluateCriteria(f([2021, 2022, 2023]), 'excluir', FAST).s3).toMatchObject({ pass: true, yearsPositive: 3 });
    const sinAnio = make(8, 2, () => 1, [2021, 2022]);
    expect(evaluateCriteria(sinAnio, 'excluir', FAST).s3).toMatchObject({ pass: false, yearsPositive: 2 });
  });
  it('S3 usa el AÑO DE ENTRADA y solo los años del protocolo (2026 no cuenta)', () => {
    const t = [...make(8, 2, () => 1, [2021, 2022]), ...make(8, 2, () => 1, [2026])];
    expect(evaluateCriteria(t, 'excluir', FAST).s3.yearsPositive).toBe(2);
  });
  it('el funding se descuenta: una ventaja que el funding se come NO pasa', () => {
    const base = make(12, 2, () => 0.3);
    expect(evaluateCriteria(base, 'excluir', FAST).all).toBe(true);
    const eaten = base.map((x) => ({ ...x, fundingR: 0.5 }));
    expect(evaluateCriteria(eaten, 'excluir', FAST).s1.pass).toBe(false);
  });
  it('veredicto: debe cumplirse con las no cubiertas EXCLUIDAS y con funding 0; si falla en una, no valida', () => {
    // las operaciones cubiertas ganan; las no cubiertas pierden: con 'cero' el resultado empeora
    const cov = make(12, 2, () => 0.6);
    const unc = make(12, 2, () => -3).map((x) => ({ ...x, covered: false, fundingR: Number.NaN }));
    const v = verdict([...cov, ...unc], FAST);
    expect(v.excluding.all).toBe(true);
    expect(v.zeroing.all).toBe(false);
    expect(v.validated).toBe(false);
  });
  it('sin operaciones: no valida y no explota', () => {
    const v = verdict([], FAST);
    expect(v.validated).toBe(false);
    expect(v.excluding.s1.ci.n).toBe(0);
  });
});
