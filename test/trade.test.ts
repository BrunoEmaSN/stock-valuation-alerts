import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, rulesVersion } from '../src/core/config';
import { simulateTrade } from '../src/core/exits/manage';
import { evaluateEntry } from '../src/core/pipeline';
import { planTrade } from '../src/core/trade';
import type { Candle } from '../src/core/types';
import { daily, hourly, m15 } from './scenario';

const reflect = (K: number) => (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const none = new Map<string, number>();
const cfg = DEFAULT_CONFIG;
const longEntry = evaluateEntry({ candles1d: daily, candles1h: hourly, candles15m: m15, breaks: none, cfg });
const shortEntry = evaluateEntry({
  candles1d: daily.map(reflect(400)),
  candles1h: hourly.map(reflect(260)),
  candles15m: m15.map(reflect(260)),
  breaks: none,
  cfg,
});
const price = (m15.at(-1) as Candle).c;

describe('plan de operación (entrada -> riesgo -> objetivos)', () => {
  it('el pipeline entrega la pata de impulso usada por la zona', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    expect(longEntry.leg).toBeDefined();
  });

  it('long: stop bajo la zona, objetivos arriba y en orden, tamaño = riesgo / R', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const r = planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg });
    if (!r.pass) throw new Error(r.reason);
    const { risk, targets, spec } = r.plan;
    expect(risk.stop).toBeLessThan(longEntry.zone.low);
    expect(risk.r).toBeCloseTo(price - risk.stop);
    expect(risk.size * risk.r).toBeCloseTo(100);
    expect(targets.tp1).toBeGreaterThan(price);
    expect(targets.tp2).toBeGreaterThan(targets.tp1);
    expect(spec).toMatchObject({ side: 'long', entry: price, stop: risk.stop, r: risk.r, tp1: targets.tp1, tp2: targets.tp2 });
  });

  it('guarda la huella de la configuración (rulesVersion)', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const r = planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg });
    if (!r.pass) throw new Error(r.reason);
    expect(r.plan.rulesVersion).toBe(rulesVersion(cfg));
  });

  it('short: el escenario reflejado da el mismo R, tamaño y múltiplos de R', () => {
    if (!longEntry.pass || !shortEntry.pass) throw new Error('debía haber señal');
    const l = planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg });
    const s = planTrade({ entry: shortEntry, entryPrice: 260 - price, riskAmount: 100, cfg });
    if (!l.pass || !s.pass) throw new Error('debían pasar');
    expect(s.plan.spec.side).toBe('short');
    expect(s.plan.risk.r).toBeCloseTo(l.plan.risk.r, 6);
    expect(s.plan.risk.size).toBeCloseTo(l.plan.risk.size, 6);
    expect(s.plan.targets.tp1R).toBeCloseTo(l.plan.targets.tp1R, 6);
    expect(s.plan.targets.tp2R).toBeCloseTo(l.plan.targets.tp2R, 6);
    expect(s.plan.spec.stop).toBeGreaterThan(s.plan.spec.entry);
  });

  it('sin pata de impulso: falla en objetivos, no inventa', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const { leg: _leg, ...sinPata } = longEntry;
    expect(planTrade({ entry: sinPata, entryPrice: price, riskAmount: 100, cfg })).toMatchObject({ pass: false, stage: 'exits' });
  });

  it('zona superada por el precio: el filtro la rechaza antes de calcular el riesgo', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    expect(planTrade({ entry: longEntry, entryPrice: longEntry.zone.low - 50, riskAmount: 100, cfg })).toMatchObject({ pass: false, stage: 'filter' });
  });

  it('con el filtro apagado, la entrada más allá del stop falla en riesgo', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const off = { ...cfg, filters: { ...cfg.filters, rejectBrokenZone: false } };
    expect(planTrade({ entry: longEntry, entryPrice: longEntry.zone.low - 50, riskAmount: 100, cfg: off })).toMatchObject({ pass: false, stage: 'risk' });
  });

  it('R mínimo en ATR: si el R es menor, el plan se rechaza en la etapa de filtros', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const ok = planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg });
    if (!ok.pass) throw new Error(ok.reason);
    const strict = { ...cfg, filters: { ...cfg.filters, minRAtr: ok.plan.risk.rAtr + 0.01 } };
    expect(planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg: strict })).toMatchObject({ pass: false, stage: 'filter' });
    const loose = { ...cfg, filters: { ...cfg.filters, minRAtr: ok.plan.risk.rAtr - 0.01 } };
    expect(planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg: loose }).pass).toBe(true);
  });

  it('R mínimo en múltiplos del costo: con un costo supuesto enorme se rechaza', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const dear = { ...cfg, filters: { ...cfg.filters, minRCostMult: 10, costBpsPerSide: 5000 } };
    expect(planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg: dear })).toMatchObject({ pass: false, stage: 'filter' });
  });

  it('el plan es ejecutable por el simulador y la suma de cierres es coherente', () => {
    if (!longEntry.pass) throw new Error('debía haber señal');
    const r = planTrade({ entry: longEntry, entryPrice: price, riskAmount: 100, cfg });
    if (!r.pass) throw new Error(r.reason);
    const future: Candle[] = [
      ...m15,
      ...Array.from({ length: 5 }, (_, i): Candle => {
        const base = price + (r.plan.targets.tp1 - price) * ((i + 1) / 4);
        return { t: (m15.at(-1) as Candle).t + (i + 1) * 900_000, o: base - 0.1, h: base + 0.1, l: base - 0.2, c: base, v: 1 };
      }),
    ];
    const pos = simulateTrade({ spec: r.plan.spec, candles: future, entryIndex: m15.length - 1, cfg });
    expect(pos.fills[0]?.reason).toBe('tp1');
    expect(pos.realizedR).toBeGreaterThan(0);
  });
});
