import { describe, expect, it } from 'vitest';
import { tradesToCsv } from '../src/core/backtest/csv';
import type { BacktestTrade } from '../src/core/backtest/engine';
import { MIN_TRADES, groupSummary, splitInOut, summarize } from '../src/core/backtest/stats';

let id = 0;
const tr = (netR: number, over: Partial<BacktestTrade> = {}): BacktestTrade => ({
  id: ++id, rulesVersion: 'r1-test', side: 'long', trigger: 'rejection', zoneTools: 'pivot+fib',
  signalT: 1_700_000_000_000 + id * 3_600_000, entry: 100, stop: 95, r: 5, rAtr: 1, tp1R: 2, tp2R: 3,
  exitT: 1_700_000_000_000 + id * 3_600_000 + 900_000, bars: 10, exits: 'tp1', grossR: netR + 0.1, costR: 0.1, netR,
  mfeR: 1, maeR: -0.5, ...over,
});

describe('summarize', () => {
  const s = summarize([tr(2), tr(-1), tr(-1), tr(0.5), tr(-1), tr(-1), tr(3)]);

  it('cuenta y promedia en R', () => {
    expect(s.n).toBe(7);
    expect(s.wins).toBe(3);
    expect(s.winRate).toBeCloseTo(3 / 7);
    expect(s.totalNetR).toBeCloseTo(1.5);
    expect(s.avgNetR).toBeCloseTo(1.5 / 7);
    expect(s.totalGrossR).toBeCloseTo(1.5 + 0.7);
    expect(s.avgCostR).toBeCloseTo(0.1);
  });

  it('promedio de ganadoras y perdedoras, y profit factor', () => {
    expect(s.avgWinR).toBeCloseTo((2 + 0.5 + 3) / 3);
    expect(s.avgLossR).toBeCloseTo(-1);
    expect(s.profitFactor).toBeCloseTo(5.5 / 4);
  });

  it('drawdown máximo de la curva acumulada y racha perdedora', () => {
    // curva: 2, 1, 0, 0.5, -0.5, -1.5, 1.5 -> pico 2, valle -1.5 => DD 3.5
    expect(s.maxDrawdownR).toBeCloseTo(3.5);
    expect(s.maxLosingStreak).toBe(2);
  });

  it('error estándar del promedio', () => {
    const xs = [2, -1, -1, 0.5, -1, -1, 3];
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
    expect(s.seNetR).toBeCloseTo(sd / Math.sqrt(7));
  });

  it('una operación de 0R cuenta como no ganadora', () => {
    expect(summarize([tr(0)])).toMatchObject({ wins: 0, winRate: 0 });
  });

  it('las operaciones de 0R cuentan para la racha no ganadora', () => {
    expect(summarize([tr(0), tr(0), tr(1)]).maxLosingStreak).toBe(2);
  });

  it('sin operaciones: ceros, sin NaN', () => {
    const e = summarize([]);
    expect(e).toMatchObject({ n: 0, winRate: 0, avgNetR: 0, profitFactor: 0, maxDrawdownR: 0, enough: false });
    expect(Object.values(e).every((v) => typeof v !== 'number' || !Number.isNaN(v))).toBe(true);
  });

  it('solo ganadoras: profit factor infinito, sin racha perdedora', () => {
    const w = summarize([tr(1), tr(2)]);
    expect(w.profitFactor).toBe(Number.POSITIVE_INFINITY);
    expect(w.maxLosingStreak).toBe(0);
  });

  it('muestra suficiente a partir de 30 operaciones', () => {
    expect(summarize(Array.from({ length: MIN_TRADES - 1 }, () => tr(1))).enough).toBe(false);
    expect(summarize(Array.from({ length: MIN_TRADES }, () => tr(1))).enough).toBe(true);
  });
});

describe('groupSummary y splitInOut', () => {
  const ts = [tr(1, { side: 'long' }), tr(-1, { side: 'short' }), tr(2, { side: 'long' })];

  it('agrupa por clave y resume cada grupo', () => {
    const g = groupSummary(ts, (t) => t.side);
    expect(g.map((x) => x.key)).toEqual(['long', 'short']);
    expect(g[0]?.summary.n).toBe(2);
    expect(g[0]?.summary.totalNetR).toBeCloseTo(3);
    expect(g[1]?.summary.n).toBe(1);
  });

  it('parte cronológica: antes del corte = en muestra; en el corte y después = fuera de muestra', () => {
    const cut = ts[1]!.signalT;
    const { inSample, outSample } = splitInOut(ts, cut);
    expect(inSample).toEqual([ts[0]]);
    expect(outSample).toEqual([ts[1], ts[2]]);
  });
});

describe('tradesToCsv', () => {
  it('encabezado + una fila por operación, horas en UTC', () => {
    const csv = tradesToCsv([tr(1.25, { signalT: Date.UTC(2026, 11, 17, 13, 30), exitT: Date.UTC(2026, 11, 17, 15, 0) }), tr(-1)]);
    const lines = csv.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^id,rulesVersion,side,trigger,zoneTools,signalUtc,exitUtc,/);
    expect(lines[1]).toContain('2026-12-17T13:30:00.000Z,2026-12-17T15:00:00.000Z');
    expect(lines[1]).toContain('1.2500');
    expect(csv.endsWith('\n')).toBe(true);
  });

  it('escapa comas y comillas', () => {
    const csv = tradesToCsv([tr(1, { exits: 'a,"b"' })]);
    expect(csv).toContain('"a,""b"""');
  });

  it('sin operaciones: solo el encabezado', () => {
    expect(tradesToCsv([]).trimEnd().split('\n')).toHaveLength(1);
  });
});
