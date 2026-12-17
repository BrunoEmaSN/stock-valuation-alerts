import { describe, expect, it } from 'vitest';
import { DEFAULT_BACKTEST, runBacktest, type BacktestInput } from '../src/core/backtest/engine';
import { closedCount } from '../src/core/candles';
import { DEFAULT_CONFIG, rulesVersion } from '../src/core/config';
import { evaluateEntry } from '../src/core/pipeline';
import type { Candle } from '../src/core/types';
import { WEEK, base15, d1, futureFrom, h1, hammer, rallyThenFade, sideways, w1 } from './btscenario';
import { DAY, HOUR, M15 } from './series';

// la línea de tiempo sintética es arbitraria: la ventana horaria se prueba aparte
const cfg = { ...DEFAULT_CONFIG, filters: { ...DEFAULT_CONFIG.filters, sessionEnabled: false } };
const reflect = (K: number) => (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const FAR = 9e15;

const run = (over: Partial<BacktestInput> & { future?: Candle[] } = {}) => {
  const { future = rallyThenFade(), ...rest } = over;
  const input: BacktestInput = {
    dir: d1, h1, m15: [...base15, ...future], fromT: base15[0]!.t, toT: FAR, cfg, bt: DEFAULT_BACKTEST, ...rest,
  };
  return runBacktest(input);
};

describe('backtest — escenario long completo', () => {
  const r = run();
  const t = r.trades[0]!;

  it('encuentra la señal del martillo y entra en su cierre', () => {
    expect(r.trades.length).toBeGreaterThanOrEqual(1);
    expect(t.side).toBe('long');
    expect(t.trigger).toBe('rejection');
    expect(t.signalT).toBe(hammer.t);
    expect(t.entry).toBe(hammer.c);
    expect(t.rulesVersion).toBe(rulesVersion(cfg));
  });

  it('recorre la operación: TP1 y TP2 primero, trailing al final; resultado positivo', () => {
    expect(t.exits.startsWith('tp1>tp2')).toBe(true);
    expect(t.exits.endsWith('trail')).toBe(true);
    expect(t.grossR).toBeGreaterThan(t.tp1R * 0.5); // al menos lo cobrado en tp1
    expect(t.mfeR).toBeGreaterThan(t.tp2R);
    expect(t.maeR).toBeLessThanOrEqual(0);
  });

  it('neto = bruto − costos, y los costos son positivos', () => {
    expect(t.costR).toBeGreaterThan(0);
    expect(t.netR).toBeCloseTo(t.grossR - t.costR, 10);
  });

  it('sin costos: neto = bruto; más costos: peor neto', () => {
    const free = run({ bt: { ...DEFAULT_BACKTEST, feeBps: 0, slippageBps: 0 } }).trades[0]!;
    expect(free.costR).toBe(0);
    expect(free.netR).toBeCloseTo(free.grossR, 10);
    const dear = run({ bt: { ...DEFAULT_BACKTEST, feeBps: 20, slippageBps: 10 } }).trades[0]!;
    expect(dear.netR).toBeLessThan(t.netR);
    expect(dear.grossR).toBeCloseTo(t.grossR, 10);
  });

  it('el embudo cierra las cuentas', () => {
    const f = r.funnel;
    expect(f.evaluations).toBe(f.stoppedAt.direction + f.stoppedAt.zone + f.stoppedAt.trigger + f.signals);
    expect(f.signals).toBe(f.planFailed.risk + f.planFailed.exits + f.planFailed.filter + f.trades + (r.openAtEnd ? 1 : 0));
    expect(f.trades).toBe(r.trades.length);
  });
});

describe('backtest — simetría long/short', () => {
  it('el escenario reflejado da la misma operación espejada', () => {
    const K = 260;
    const long = run().trades[0]!;
    const short = run({
      dir: d1.map(reflect(400)),
      h1: h1.map(reflect(K)),
      m15: [...base15, ...rallyThenFade()].map(reflect(K)),
    }).trades[0]!;
    expect(short.side).toBe('short');
    expect(short.trigger).toBe(long.trigger);
    expect(short.exits).toBe(long.exits);
    expect(short.grossR).toBeCloseTo(long.grossR, 6);
    expect(short.tp1R).toBeCloseTo(long.tp1R, 6);
  });
});

describe('backtest — sin look-ahead', () => {
  const full = run();
  const t = full.trades[0]!;

  it('cortar los datos justo después de la salida da la misma operación', () => {
    const cut = run({ toT: t.exitT + M15 });
    expect(cut.trades[0]).toEqual(t);
  });

  it('si los datos se cortan antes de la salida, la operación queda abierta y no cuenta', () => {
    const cut = run({ toT: t.signalT + 5 * M15 });
    expect(cut.trades).toHaveLength(0);
    expect(cut.openAtEnd).toBeDefined();
    expect(cut.openAtEnd?.signalT).toBe(t.signalT);
  });

  it('lo que pasa DESPUÉS de la salida no cambia la operación (datos futuros basura)', () => {
    const idx = base15.length + rallyThenFade().findIndex((c) => c.t === t.exitT);
    const m15All = [...base15, ...rallyThenFade()];
    const garbage = m15All.map((c, i) => (i > idx + 1 ? { ...c, o: 1, h: 9999, l: 0.01, c: 5000 } : c));
    const g = runBacktest({ dir: d1, h1, m15: garbage, fromT: base15[0]!.t, toT: FAR, cfg, bt: DEFAULT_BACKTEST });
    expect(g.trades[0]).toEqual(t);
  });

  it('una vela HORARIA que cierra después de la señal no afecta la decisión (look-ahead en 1h)', () => {
    // abre en la 80 y cierra ~1 h después: la señal (vela 60) no puede verla
    const crash: Candle = { t: h1.at(-1)!.t + 80 * M15, o: 900, h: 5000, l: 1, c: 1000, v: 1 };
    expect(crash.t + HOUR).toBeGreaterThan(hammer.t + M15);
    const g = run({ h1: [...h1, crash] });
    expect(g.trades[0]).toEqual(t);
  });

  it('una vela diaria que cierra en el futuro no afecta decisiones anteriores', () => {
    // la señal está en la vela 60 y la operación sale en la ~128; esta diaria cierra en la 180
    const crash: Candle = { t: d1.at(-1)!.t + 180 * M15, o: 300, h: 300, l: 1, c: 1, v: 1 };
    const g = run({ dir: [...d1, crash] });
    expect(g.trades[0]).toEqual(t);
  });
});

describe('backtest — salida por contexto', () => {
  // diaria irregular a propósito: cierra en la vela 108, 48 velas (12 h) después de la entrada (vela 60)
  const crash: Candle = { t: d1.at(-1)!.t + 108 * M15, o: 300, h: 300, l: 1, c: 1, v: 1 };
  const side = (ctx: boolean) => run({ future: sideways(), dir: [...d1, crash], bt: { ...DEFAULT_BACKTEST, contextExit: ctx } }).trades[0]!;

  it('con contextExit la operación se corta cuando la dirección diaria se invalida', () => {
    const t = side(true);
    expect(t.exits).toBe('context');
    expect(t.bars).toBeLessThan(96);
  });

  it('sin contextExit sigue hasta la salida por tiempo', () => {
    const t = side(false);
    expect(t.exits).toBe('time');
    expect(t.bars).toBe(DEFAULT_CONFIG.exits.maxHoldBars);
  });
});

describe('backtest — costos exactos', () => {
  it('una operación que corta el stop pierde 1R bruto y paga entrada + salida', () => {
    const bt = DEFAULT_BACKTEST;
    const t = run({ future: futureFrom([[0, 124], [25, 100]]) }).trades[0]!;
    expect(t.exits).toBe('stop');
    expect(t.grossR).toBeCloseTo(-1, 6);
    const bps = (bt.feeBps + bt.slippageBps) / 10_000;
    expect(t.costR).toBeCloseTo(((t.entry + t.stop) * bps) / t.r, 8);
    expect(t.netR).toBeCloseTo(-1 - t.costR, 8);
  });
});

describe('backtest — una posición a la vez', () => {
  it('mientras hay una operación abierta no se evalúan velas (el embudo lo refleja)', () => {
    const r = run();
    const t = r.trades[0]!;
    const all = [...base15, ...rallyThenFade()];
    const si = all.findIndex((c) => c.t === t.signalT);
    const ei = all.findIndex((c) => c.t === t.exitT);
    expect(r.funnel.evaluations).toBe(all.length - (ei - si));
  });
});

describe('backtest — rango y datos', () => {
  it('fromT posterior a la señal: no la ve', () => {
    const r = run({ fromT: hammer.t + M15 });
    expect(r.trades.filter((t) => t.signalT === hammer.t)).toHaveLength(0);
  });

  it('sin velas en el rango: no evalúa nada', () => {
    const r = run({ fromT: FAR - 1 });
    expect(r.funnel.evaluations).toBe(0);
    expect(r.trades).toHaveLength(0);
  });

  it('una posición a la vez: las señales durante una operación no se evalúan', () => {
    const t = run().trades[0]!;
    const rest = run().trades.slice(1);
    for (const o of rest) expect(o.signalT).toBeGreaterThan(t.exitT);
  });
});

describe('backtest — ventana operativa', () => {
  const HOUR_MS = 3_600_000;
  const closeHour = Math.floor((((hammer.t + M15) % DAY) / HOUR_MS));
  const win = (start: number, end: number) => ({ ...cfg, filters: { ...cfg.filters, sessionEnabled: true, sessionStartUtcHour: start, sessionEndUtcHour: end } });

  it('con la ventana alrededor de la señal, opera', () => {
    const r = run({ cfg: win(closeHour, closeHour + 1) });
    expect(r.trades[0]?.signalT).toBe(hammer.t);
  });

  it('con la ventana en otro horario, no evalúa ni opera, y lo cuenta', () => {
    const other = (closeHour + 6) % 24;
    const r = run({ cfg: win(other, other + 1) });
    expect(r.trades).toHaveLength(0);
    expect(r.funnel.outsideWindow).toBeGreaterThan(0);
    const n = base15.length + rallyThenFade().length;
    expect(r.funnel.outsideWindow + r.funnel.evaluations).toBe(n);
  });

  it('la señal fuera de la ventana no se toma aunque la regla la daría', () => {
    const inside = run({ cfg: win(closeHour, closeHour + 1) }).trades.length;
    const outside = run({ cfg: win((closeHour + 3) % 24, (closeHour + 4) % 24) }).trades.length;
    expect(inside).toBeGreaterThan(0);
    expect(outside).toBe(0);
  });

  it('la operación abierta se gestiona aunque se salga de la ventana', () => {
    // ventana de 1 h: la operación dura más de 1 h y aun así llega a su salida
    const r = run({ cfg: win(closeHour, closeHour + 1) });
    expect(r.trades[0]!.bars).toBeGreaterThan(4);
    expect(r.trades[0]!.exits).toContain('tp1');
  });
});

describe('backtest — dirección semanal', () => {
  const weekly = { ...DEFAULT_BACKTEST, directionTf: '1w' as const };
  const wk = (over: Partial<BacktestInput> & { future?: Candle[] } = {}) => run({ dir: w1, bt: weekly, ...over });

  it('con velas semanales de la misma tendencia, da la misma señal', () => {
    const d = run().trades[0]!;
    const w = wk().trades[0]!;
    expect(w.signalT).toBe(d.signalT);
    expect(w.side).toBe('long');
    expect(w.entry).toBe(d.entry);
  });

  it('una vela semanal que cierra ANTES de la señal y revierte la tendencia la anula', () => {
    // cierra en la vela 20 de la serie 15m, antes del martillo (vela 60)
    const crash: Candle = { t: base15[0]!.t + 20 * M15 - WEEK, o: 300, h: 300, l: 1, c: 1, v: 1 };
    expect(wk({ dir: [...w1, crash] }).trades).toHaveLength(0);
  });

  it('una vela semanal que cierra DESPUÉS de la salida no cambia nada (sin look-ahead)', () => {
    const t = wk().trades[0]!;
    const crash: Candle = { t: base15[0]!.t + 190 * M15 - WEEK, o: 300, h: 300, l: 1, c: 1, v: 1 };
    expect(wk({ dir: [...w1, crash] }).trades[0]).toEqual(t);
  });

  it('la salida por contexto usa la temporalidad semanal', () => {
    const crash: Candle = { t: base15[0]!.t + 108 * M15 - WEEK, o: 300, h: 300, l: 1, c: 1, v: 1 };
    const t = wk({ future: sideways(), dir: [...w1, crash] }).trades[0]!;
    expect(t.exits).toBe('context');
  });
});

describe('backtest — el contexto cacheado equivale a recalcular en cada vela', () => {
  // 20 horas más de velas horarias que van cerrando DURANTE la corrida y cambian ATR, pivotes y EMAs
  const hStep = 3_600_000;
  const extra: Candle[] = Array.from({ length: 20 }, (_, k) => {
    const c = 123.6 + 6 * Math.sin(k / 2) + k * 0.4;
    return { t: h1.at(-1)!.t + (k + 1) * hStep, o: c - 0.5, h: c + 2.5, l: c - 2.5, c, v: 1 };
  });
  const h1x = [...h1, ...extra];
  const m15 = [...base15, ...sideways().slice(0, 60)];

  it('cada decisión del motor coincide con evaluateEntry sin caché', () => {
    const traced: Array<{ i: number; T: number; result: unknown }> = [];
    runBacktest({ dir: d1, h1: h1x, m15, fromT: m15[0]!.t, toT: FAR, cfg, bt: DEFAULT_BACKTEST, trace: (e) => traced.push(e) });
    expect(traced.length).toBeGreaterThan(40);
    // el escenario realmente cambia de contexto durante la corrida (si no, el test no prueba nada)
    const nhs = new Set(traced.map((e) => closedCount(h1x, '1h', e.T)));
    expect(nhs.size).toBeGreaterThan(5);
    for (const e of traced) {
      const direct = evaluateEntry({
        candles1d: d1.slice(Math.max(0, closedCount(d1, '1d', e.T) - 300), closedCount(d1, '1d', e.T)),
        candles1h: h1x.slice(Math.max(0, closedCount(h1x, '1h', e.T) - 500), closedCount(h1x, '1h', e.T)),
        candles15m: m15.slice(Math.max(0, e.i + 1 - 200), e.i + 1),
        breaks: new Map(),
        cfg,
      });
      expect(e.result).toEqual(direct);
    }
  });
});
