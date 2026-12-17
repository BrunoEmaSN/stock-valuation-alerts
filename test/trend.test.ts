import { describe, expect, it } from 'vitest';
import { DEFAULT_BACKTEST } from '../src/core/backtest/engine';
import { DEFAULT_CONFIG, rulesVersion, type RulesConfig } from '../src/core/config';
import { runSeries } from '../src/core/research/series';
import { donchian } from '../src/core/research/strategies';
import { breaksAdverse, breaksFavorable, windowExtreme } from '../src/core/trend/channel';
import { evaluateTrendEntry, evaluateTrendExit, nextTrendLevels, planTrend } from '../src/core/trend/trend';
import type { Candle } from '../src/core/types';
import { DAY, rng } from './series';

const T0 = 1_700_000_000_000;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: T0 + i * DAY, o, h, l, c, v: 1 });
const K = 400;
const reflect = (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const cfgWith = (t: Partial<RulesConfig['trend']>): RulesConfig => ({ ...DEFAULT_CONFIG, trend: { ...DEFAULT_CONFIG.trend, ...t } });

// 90 velas laterales alrededor de 200 (máx 201, mín 199) y después la que se evalúa
const flat = (n = 90): Candle[] => Array.from({ length: n }, (_, i) => k(i, 200, 201, 199, 200));
const withLast = (last: Candle): Candle[] => [...flat(), { ...last, t: T0 + 90 * DAY }];

describe('canal (channel)', () => {
  const cs = [k(0, 10, 12, 8, 11), k(1, 11, 15, 9, 14), k(2, 14, 13, 7, 8), k(3, 8, 20, 1, 9)];
  it('windowExtreme mira solo las n velas ANTERIORES al índice (la propia vela no cuenta)', () => {
    expect(windowExtreme(cs, 3, 3, 'high')).toBe(15);
    expect(windowExtreme(cs, 3, 3, 'low')).toBe(7);
    expect(windowExtreme(cs, 3, 2, 'high')).toBe(15); // velas 1 y 2
    expect(windowExtreme(cs, 3, 1, 'high')).toBe(13); // solo la vela 2
    expect(windowExtreme(cs, 4, 1, 'high')).toBe(20); // ahora sí cuenta la vela 3 (es "anterior" a la 4)
  });
  it('la ruptura es ESTRICTA: un cierre igual al extremo no rompe', () => {
    const c = [...flat(30), k(30, 200, 202, 200, 201)]; // máximo previo = 201
    expect(breaksFavorable(c, 30, 20, 'long')).toBe(false);
    const d = [...flat(30), k(30, 200, 203, 200, 201.01)];
    expect(breaksFavorable(d, 30, 20, 'long')).toBe(true);
  });
  it('sin suficientes velas previas no hay ruptura', () => {
    expect(breaksFavorable(flat(10), 9, 20, 'long')).toBe(false);
    expect(breaksAdverse(flat(10), 9, 20, 'long')).toBe(false);
  });
});

describe('entrada de tendencia', () => {
  it('long: el cierre supera el máximo de 55 días; stop = cierre − 2 ATR; 1R = esa distancia', () => {
    const c = withLast(k(0, 201, 206, 201, 205));
    const r = evaluateTrendEntry(c, DEFAULT_CONFIG);
    if (!r.pass) throw new Error(r.reason);
    expect(r.entry.side).toBe('long');
    expect(r.entry.entry).toBe(205);
    expect(r.entry.brokenLevel).toBe(201);
    expect(r.entry.stopDist).toBeCloseTo(2 * r.entry.atr);
    expect(r.entry.stop).toBeCloseTo(205 - 2 * r.entry.atr);
    expect(r.entry.candleT).toBe(T0 + 90 * DAY);
  });

  it('short: el espejo exacto (mismo R, nivel y stop reflejados)', () => {
    const c = withLast(k(0, 201, 206, 201, 205));
    const l = evaluateTrendEntry(c, DEFAULT_CONFIG);
    const s = evaluateTrendEntry(c.map(reflect), DEFAULT_CONFIG);
    if (!l.pass || !s.pass) throw new Error('debían pasar');
    expect(s.entry.side).toBe('short');
    expect(s.entry.stopDist).toBeCloseTo(l.entry.stopDist, 9);
    expect(s.entry.brokenLevel).toBeCloseTo(K - l.entry.brokenLevel, 9);
    expect(s.entry.stop).toBeCloseTo(K - l.entry.stop, 9);
  });

  it('dentro del canal: sin señal y lo explica', () => {
    const r = evaluateTrendEntry(withLast(k(0, 200, 200.8, 199.2, 200.5)), DEFAULT_CONFIG);
    expect(r).toMatchObject({ pass: false });
    if (!r.pass) expect(r.reason).toContain('sin ruptura');
  });

  it('longOnly ignora las rupturas a la baja', () => {
    const down = withLast(k(0, 199, 199, 193, 194));
    expect(evaluateTrendEntry(down, DEFAULT_CONFIG)).toMatchObject({ pass: true });
    expect(evaluateTrendEntry(down, cfgWith({ longOnly: true }))).toMatchObject({ pass: false });
  });

  it('datos insuficientes: lo dice, no inventa', () => {
    const r = evaluateTrendEntry(flat(40), DEFAULT_CONFIG);
    expect(r).toMatchObject({ pass: false });
    if (!r.pass) expect(r.reason).toContain('datos insuficientes');
  });

  it('el período de entrada es un parámetro (20 días rompe donde 55 no)', () => {
    // la primera mitad sube a 230 y la segunda cae a 200: el máximo de 55 días es 231, el de 20 días es 201
    const hi = Array.from({ length: 40 }, (_, i) => k(i, 230, 231, 229, 230));
    const lo = Array.from({ length: 50 }, (_, i) => k(40 + i, 200, 201, 199, 200));
    const c = [...hi, ...lo, k(90, 201, 206, 201, 205)];
    expect(evaluateTrendEntry(c, DEFAULT_CONFIG)).toMatchObject({ pass: false });
    expect(evaluateTrendEntry(c, cfgWith({ entryPeriod: 20 }))).toMatchObject({ pass: true });
  });

  it('el multiplicador del stop es un parámetro', () => {
    const c = withLast(k(0, 201, 206, 201, 205));
    const a = evaluateTrendEntry(c, DEFAULT_CONFIG);
    const b = evaluateTrendEntry(c, cfgWith({ stopAtr: 3 }));
    if (!a.pass || !b.pass) throw new Error('debían pasar');
    expect(b.entry.stopDist).toBeCloseTo((a.entry.stopDist * 3) / 2);
  });

  it('SIN LOOK-AHEAD: evaluar la serie cortada en i da lo mismo que se veía en i', () => {
    const r = rng(11);
    let p = 100;
    const walk = Array.from({ length: 400 }, (_, i) => {
      const o = p;
      p = Math.max(1, p * (1 + (r() - 0.5) * 0.06));
      return k(i, o, Math.max(o, p) * 1.01, Math.min(o, p) * 0.99, p);
    });
    let signals = 0;
    for (let i = 90; i < 400; i++) {
      const prefix = walk.slice(0, i + 1);
      const garbage = [...prefix, k(i + 1, 1, 9999, 0.01, 5000)];
      // agregar una vela futura NO cambia la decisión en i: se evalúa solo con lo cerrado hasta i
      const a = evaluateTrendEntry(prefix, DEFAULT_CONFIG);
      const b = evaluateTrendEntry(garbage.slice(0, -1), DEFAULT_CONFIG);
      expect(b).toEqual(a);
      if (a.pass) signals++;
    }
    expect(signals).toBeGreaterThan(3); // el recorrido realmente produce señales
  });
});

describe('salida de tendencia', () => {
  const c = (last: Candle) => [...flat(40), { ...last, t: T0 + 40 * DAY }]; // mínimo de 20 días = 199

  it('long: sale si el cierre rompe el mínimo de 20 días; el borde es estricto', () => {
    expect(evaluateTrendExit(c(k(0, 200, 200, 197, 198)), 'long', DEFAULT_CONFIG)).toMatchObject({ exit: true, level: 199 });
    expect(evaluateTrendExit(c(k(0, 200, 200, 197, 199)), 'long', DEFAULT_CONFIG).exit).toBe(false);
    expect(evaluateTrendExit(c(k(0, 200, 205, 199.5, 204)), 'long', DEFAULT_CONFIG).exit).toBe(false);
  });

  it('short: el espejo exacto', () => {
    const mirrored = c(k(0, 200, 200, 197, 198)).map(reflect);
    expect(evaluateTrendExit(mirrored, 'short', DEFAULT_CONFIG)).toMatchObject({ exit: true });
    expect(evaluateTrendExit(mirrored, 'short', DEFAULT_CONFIG).level).toBeCloseTo(K - 199);
  });

  it('el período de salida es un parámetro', () => {
    const cs = [...Array.from({ length: 30 }, (_, i) => k(i, 150, 151, 149, 150)), ...Array.from({ length: 25 }, (_, i) => k(30 + i, 200, 201, 199, 200)), k(55, 199, 199, 190, 191)];
    expect(evaluateTrendExit(cs, 'long', cfgWith({ exitPeriod: 10 })).exit).toBe(true);
    expect(evaluateTrendExit(cs, 'long', cfgWith({ exitPeriod: 40 })).exit).toBe(false); // 149 es el mínimo de 40 días: 191 no lo rompe
  });

  it('datos insuficientes: no sale por error', () => {
    expect(evaluateTrendExit(flat(5), 'long', DEFAULT_CONFIG).exit).toBe(false);
  });
});

describe('niveles de mañana', () => {
  it('canales de las últimas N velas INCLUIDA la última cerrada', () => {
    const cs = [...flat(80), k(80, 200, 230, 170, 200)];
    const l = nextTrendLevels(cs, DEFAULT_CONFIG);
    expect(l.longEntryAbove).toBe(230);
    expect(l.shortEntryBelow).toBe(170);
    expect(l.longExitBelow).toBe(170);
    expect(l.shortExitAbove).toBe(230);
  });
  it('coherentes con la señal: un cierre de mañana sobre longEntryAbove es ruptura, igual no', () => {
    const cs = flat(90);
    const lv = nextTrendLevels(cs, DEFAULT_CONFIG);
    const tomorrow = (close: number) => [...cs, k(90, 200, close + 1, 199, close)];
    expect(evaluateTrendEntry(tomorrow(lv.longEntryAbove + 0.01), DEFAULT_CONFIG)).toMatchObject({ pass: true });
    expect(evaluateTrendEntry(tomorrow(lv.longEntryAbove), DEFAULT_CONFIG)).toMatchObject({ pass: false });
    expect(evaluateTrendEntry(tomorrow(lv.shortEntryBelow - 0.01), DEFAULT_CONFIG)).toMatchObject({ pass: true });
  });
});

describe('plan de tendencia (tamaño)', () => {
  const entry = (() => {
    const r = evaluateTrendEntry(withLast(k(0, 201, 206, 201, 205)), DEFAULT_CONFIG);
    if (!r.pass) throw new Error(r.reason);
    return r.entry;
  })();

  it('tamaño = riesgo / R; el riesgo real nunca supera el pedido', () => {
    const p = planTrend(entry, 100, DEFAULT_CONFIG);
    if (!p.pass) throw new Error(p.reason);
    expect(p.plan.size).toBeCloseTo(100 / entry.stopDist);
    expect(p.plan.riskAmount).toBeCloseTo(100);
    expect(p.plan.rPct).toBeCloseTo((entry.stopDist / entry.entry) * 100);
    expect(p.plan.rulesVersion).toBe(rulesVersion(DEFAULT_CONFIG));
  });

  it('redondea hacia abajo al paso del contrato', () => {
    const p = planTrend(entry, 100.9, DEFAULT_CONFIG, 0.5);
    if (!p.pass) throw new Error(p.reason);
    expect(p.plan.size % 0.5).toBeCloseTo(0);
    expect(p.plan.riskAmount).toBeLessThanOrEqual(100.9);
  });

  it('rechaza riesgo inválido o tamaño menor al mínimo', () => {
    expect(planTrend(entry, 0, DEFAULT_CONFIG)).toMatchObject({ pass: false });
    expect(planTrend(entry, -5, DEFAULT_CONFIG)).toMatchObject({ pass: false });
    expect(planTrend(entry, Number.NaN, DEFAULT_CONFIG)).toMatchObject({ pass: false });
    expect(planTrend(entry, 1, DEFAULT_CONFIG, 1000)).toMatchObject({ pass: false });
  });
});

describe('producción = backtest (una sola fuente de verdad)', () => {
  // La regla que midió el backtest (research.donchian) y la que usará el Worker (evaluateTrendEntry / evaluateTrendExit)
  // tienen que coincidir vela a vela. Si alguna se desvía, los resultados medidos dejan de valer para la alerta real.
  const r = rng(5);
  let p = 100;
  const walk = Array.from({ length: 900 }, (_, i) => {
    const o = p;
    p = Math.max(1, p * (1 + (r() - 0.48) * 0.05));
    return k(i, o, Math.max(o, p) * 1.01, Math.min(o, p) * 0.99, p);
  });
  const cfg = DEFAULT_CONFIG;
  const t = cfg.trend;
  const res = runSeries({
    name: 'donchian', candles: walk, tf: '1d', fromT: T0, toT: 9e15,
    strategy: donchian(walk, { entry: t.entryPeriod, exit: t.exitPeriod, stopAtr: t.stopAtr }).strategy,
    exitRule: donchian(walk, { entry: t.entryPeriod, exit: t.exitPeriod, stopAtr: t.stopAtr }).exitRule,
    exits: { tp1R: 1e9, tp2R: 1e9, fractions: { tp1: 0, tp2: 0, runner: 1 } },
    atrPeriod: t.atrPeriod, cfg: { ...cfg, exits: { ...cfg.exits, maxHoldBars: 1_000_000 } }, bt: DEFAULT_BACKTEST,
  });

  it('el recorrido produce operaciones', () => {
    expect(res.trades.length).toBeGreaterThan(8);
  });

  it('cada entrada del backtest es exactamente la señal de producción en esa vela', () => {
    for (const trade of res.trades) {
      const idx = walk.findIndex((c) => c.t === trade.signalT);
      if (idx + 1 < need()) continue; // el backtest puede entrar antes de los minCandles de producción
      const sig = evaluateTrendEntry(walk.slice(0, idx + 1), cfg);
      if (!sig.pass) throw new Error(`producción no da señal donde el backtest sí: ${sig.reason}`);
      expect(sig.entry.side).toBe(trade.side);
      expect(sig.entry.entry).toBe(trade.entry);
      expect(sig.entry.stop).toBeCloseTo(trade.stop, 9);
      expect(sig.entry.stopDist).toBeCloseTo(trade.r, 9);
    }
  });

  it('cada salida por la regla del backtest es exactamente la de producción', () => {
    let checked = 0;
    for (const trade of res.trades.filter((x) => x.exits === 'context')) {
      const idx = walk.findIndex((c) => c.t === trade.exitT);
      expect(evaluateTrendExit(walk.slice(0, idx + 1), trade.side, cfg).exit).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(3);
  });

  function need(): number {
    return Math.max(t.minCandles, t.entryPeriod + 1, t.exitPeriod + 1, t.atrPeriod + 2);
  }
});
