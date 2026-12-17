import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { clusterLevels, findZones, zoneContaining, type Level, type Zone } from '../src/core/rules/zone';
import { HOUR, candlesFromCloses, path } from './series';

const lv = (price: number, tool: Level['tool']): Level => ({ price, tool, label: `${tool}@${price}` });

describe('clusterLevels', () => {
  it('agrupa niveles cercanos de herramientas distintas', () => {
    const z = clusterLevels([lv(100, 'pivot'), lv(100.3, 'fib'), lv(101, 'ema'), lv(110, 'pivot')], 0.5, 2, 1);
    expect(z).toHaveLength(1);
    expect(z[0]).toMatchObject({ low: 100, high: 100.3, tools: ['pivot', 'fib'] });
  });
  it('dos pivotes juntos NO son confluencia', () => {
    expect(clusterLevels([lv(100, 'pivot'), lv(100.2, 'pivot')], 0.5, 2, 1)).toEqual([]);
  });
  it('el ancho de un cluster nunca supera la tolerancia desde su primer nivel', () => {
    const z = clusterLevels([lv(100, 'pivot'), lv(100.4, 'fib'), lv(100.8, 'ema'), lv(101.2, 'pivot')], 0.5, 2, 1);
    for (const zone of z) expect(zone.high - zone.low).toBeLessThanOrEqual(0.5);
  });
  it('con minTools=1 cualquier nivel es zona', () => {
    expect(clusterLevels([lv(100, 'pivot')], 0.5, 1, 1)).toHaveLength(1);
  });
});

describe('zoneContaining', () => {
  const mk = (low: number, high: number): Zone => ({
    low, high, mid: (low + high) / 2, tools: ['pivot', 'fib'], levels: [], atr: 2,
  });
  const cfg = DEFAULT_CONFIG; // proximityAtr 0.5 -> prox = 1

  it('acepta precios dentro de la zona o a menos de la tolerancia', () => {
    const zs = [mk(100, 102)];
    expect(zoneContaining(zs, [101], cfg)).toBe(zs[0]);
    expect(zoneContaining(zs, [102.9], cfg)).toBe(zs[0]);
    expect(zoneContaining(zs, [103.1], cfg)).toBeUndefined();
    expect(zoneContaining(zs, [98.9], cfg)).toBeUndefined();
  });
  it('mira también el cierre previo (no pierde una ruptura que cerró lejos)', () => {
    const zs = [mk(100, 102)];
    expect(zoneContaining(zs, [101.5, 106], cfg)).toBe(zs[0]);
  });
  it('con varias candidatas elige la más cercana al último precio', () => {
    const zs = [mk(100, 101), mk(102, 103)];
    expect(zoneContaining(zs, [102.6], cfg)).toBe(zs[1]);
  });
  it('sin zonas o sin precios devuelve undefined', () => {
    expect(zoneContaining([], [100], cfg)).toBeUndefined();
    expect(zoneContaining([mk(1, 2)], [], cfg)).toBeUndefined();
  });
});

describe('findZones (paso 2)', () => {
  // rango 100-110, rally con parada en ~124, impulso a 160, retroceso a ~124
  const closes = path(
    [[0, 100], [60, 100], [100, 110], [140, 110], [160, 124], [190, 124], [200, 124], [230, 160], [260, 160], [300, 124], [330, 124]],
    0.4,
  );
  const candles = candlesFromCloses(closes, { stepMs: HOUR, rangePct: 0.004 });

  it('encuentra la zona de confluencia: Fibonacci 0.618 + pivotes previos', () => {
    const r = findZones(candles, 'long', DEFAULT_CONFIG);
    expect(r.pass).toBe(true);
    if (!r.pass) return;
    const z = r.zones.find((x) => x.tools.includes('fib') && x.tools.includes('pivot'));
    expect(z).toBeDefined();
    expect(z!.low).toBeGreaterThan(122);
    expect(z!.high).toBeLessThan(124);
    expect(z!.levels.some((l) => l.label === 'fib 0.618')).toBe(true);
  });

  it('informa la pata de Fibonacci y la hora de cada pivote (para verificar en el gráfico)', () => {
    const r = findZones(candles, 'long', DEFAULT_CONFIG);
    if (!r.pass) throw new Error(r.reason);
    expect(r.leg).toBeDefined();
    expect(r.leg!.fromPrice).toBeLessThan(r.leg!.toPrice); // pata alcista: de piso a techo
    expect(r.leg!.toT).toBeGreaterThan(r.leg!.fromT);
    const pivots = r.zones.flatMap((z) => z.levels).filter((l) => l.tool === 'pivot');
    expect(pivots.length).toBeGreaterThan(0);
    expect(pivots.every((l) => typeof l.t === 'number')).toBe(true);
    const others = r.zones.flatMap((z) => z.levels).filter((l) => l.tool !== 'pivot');
    expect(others.every((l) => l.t === undefined)).toBe(true);
  });

  it('todas las zonas cumplen minTools y el ancho máximo', () => {
    const r = findZones(candles, 'long', DEFAULT_CONFIG);
    if (!r.pass) throw new Error(r.reason);
    for (const z of r.zones) {
      expect(z.tools.length).toBeGreaterThanOrEqual(DEFAULT_CONFIG.zone.minTools);
      expect(z.high - z.low).toBeLessThanOrEqual(DEFAULT_CONFIG.zone.clusterAtr * r.atr + 1e-9);
    }
  });

  it('el mismo input da el mismo resultado (determinístico)', () => {
    expect(findZones(candles, 'long', DEFAULT_CONFIG)).toEqual(findZones(candles, 'long', DEFAULT_CONFIG));
  });

  it('datos insuficientes -> se corta con el motivo', () => {
    const r = findZones(candles.slice(0, 100), 'long', DEFAULT_CONFIG);
    expect(r).toMatchObject({ pass: false });
    if (!r.pass) expect(r.reason).toMatch(/datos insuficientes/);
  });
});
