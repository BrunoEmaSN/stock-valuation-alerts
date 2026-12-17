import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { evaluateEntry } from '../src/core/pipeline';
import type { Candle } from '../src/core/types';
import { DAY, M15, candlesFromCloses, path } from './series';
import { daily, hourly, m15, m15Base } from './scenario';

const reflect = (K: number) => (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const none = new Map<string, number>();

const entry = (over: Partial<Parameters<typeof evaluateEntry>[0]> = {}) =>
  evaluateEntry({ candles1d: daily, candles1h: hourly, candles15m: m15, breaks: none, cfg: DEFAULT_CONFIG, ...over });

describe('pipeline de entrada (corte temprano)', () => {
  it('camino feliz long: dirección + zona + rechazo', () => {
    const r = entry();
    expect(r.pass).toBe(true);
    if (!r.pass) return;
    expect(r.side).toBe('long');
    expect(r.trigger.kind).toBe('rejection');
    expect(r.zone.tools).toEqual(expect.arrayContaining(['fib', 'pivot']));
    expect(r.zone.low).toBeLessThan(123.9);
  });

  it('camino feliz short: el mismo escenario reflejado', () => {
    const r = entry({
      candles1d: daily.map(reflect(400)),
      candles1h: hourly.map(reflect(260)),
      candles15m: m15.map(reflect(260)),
    });
    expect(r.pass).toBe(true);
    if (r.pass) {
      expect(r.side).toBe('short');
      expect(r.trigger.kind).toBe('rejection');
    }
  });

  it('diario lateral: se corta en dirección y no se calcula nada más', () => {
    const flat = candlesFromCloses(path([[0, 100], [299, 100]], 2, 0.3), { stepMs: DAY, rangePct: 0.01 });
    expect(entry({ candles1d: flat })).toMatchObject({ pass: false, stage: 'direction' });
  });

  it('precio lejos de toda zona: se corta en zona', () => {
    const far = candlesFromCloses(path([[0, 142], [59, 140]]), { stepMs: M15, rangePct: 0.002 });
    const r = entry({ candles15m: far });
    expect(r).toMatchObject({ pass: false, stage: 'zone' });
    if (!r.pass) expect(r.reason).toMatch(/no está en una zona/);
  });

  it('en zona pero sin disparador: se corta en trigger con su motivo', () => {
    const r = entry({ candles15m: m15Base });
    expect(r).toMatchObject({ pass: false, stage: 'trigger' });
  });

  it('datos horarios insuficientes: se corta en zona con el motivo', () => {
    const r = entry({ candles1h: hourly.slice(0, 80) });
    expect(r).toMatchObject({ pass: false, stage: 'zone' });
    if (!r.pass) expect(r.reason).toMatch(/datos insuficientes/);
  });

  it('es determinístico', () => {
    expect(entry()).toEqual(entry());
  });
});
