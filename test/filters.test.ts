import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type RulesConfig } from '../src/core/config';
import { checkMinR, checkZoneIntact, inSession } from '../src/core/filters';
import type { Zone } from '../src/core/rules/zone';

const H = 3_600_000;
const D0 = Date.UTC(2026, 11, 17); // 17-dic-2026 00:00 UTC
const at = (h: number, m = 0, s = 0, ms = 0) => D0 + h * H + m * 60_000 + s * 1000 + ms;
const cfgWith = (f: Partial<RulesConfig['filters']>): RulesConfig => ({ ...DEFAULT_CONFIG, filters: { ...DEFAULT_CONFIG.filters, ...f } });
const zone: Zone = { low: 96, high: 100, mid: 98, tools: ['pivot', 'fib'], levels: [], atr: 2 };

describe('ventana operativa (09–23 hs Argentina = 12–02 UTC)', () => {
  const cfg = DEFAULT_CONFIG;
  it('por defecto es la ventana de Bruno', () => {
    expect(cfg.filters.sessionStartUtcHour).toBe(12);
    expect(cfg.filters.sessionEndUtcHour).toBe(2);
  });
  it('el inicio es inclusivo y el fin exclusivo', () => {
    expect(inSession(at(11, 59, 59, 999), cfg)).toBe(false);
    expect(inSession(at(12), cfg)).toBe(true);
    expect(inSession(at(1, 59, 59, 999), cfg)).toBe(true);
    expect(inSession(at(2), cfg)).toBe(false);
  });
  it('cruza la medianoche', () => {
    for (const h of [12, 18, 23, 0, 1]) expect(inSession(at(h, 30), cfg)).toBe(true);
    for (const h of [2, 6, 11]) expect(inSession(at(h, 30), cfg)).toBe(false);
  });
  it('vale igual cualquier día (no depende de la fecha)', () => {
    for (let d = 0; d < 7; d++) expect(inSession(at(13) + d * 24 * H, cfg)).toBe(true);
    for (let d = 0; d < 7; d++) expect(inSession(at(5) + d * 24 * H, cfg)).toBe(false);
  });
  it('ventana que no cruza la medianoche (09–17)', () => {
    const c = cfgWith({ sessionStartUtcHour: 9, sessionEndUtcHour: 17 });
    expect(inSession(at(8, 59), c)).toBe(false);
    expect(inSession(at(9), c)).toBe(true);
    expect(inSession(at(16, 59), c)).toBe(true);
    expect(inSession(at(17), c)).toBe(false);
  });
  it('desactivada: siempre dentro', () => {
    const c = cfgWith({ sessionEnabled: false });
    for (const h of [0, 5, 11, 12, 20]) expect(inSession(at(h), c)).toBe(true);
  });
  it('horas con fracción (09:30)', () => {
    const c = cfgWith({ sessionStartUtcHour: 9.5, sessionEndUtcHour: 17 });
    expect(inSession(at(9, 29), c)).toBe(false);
    expect(inSession(at(9, 30), c)).toBe(true);
  });
});

describe('zona intacta', () => {
  it('long: rota solo si la entrada está bajo el piso de la zona', () => {
    expect(checkZoneIntact('long', 95.99, zone, DEFAULT_CONFIG)).toMatchObject({ pass: false, filter: 'brokenZone' });
    expect(checkZoneIntact('long', 96, zone, DEFAULT_CONFIG)).toEqual({ pass: true });
    expect(checkZoneIntact('long', 130, zone, DEFAULT_CONFIG)).toEqual({ pass: true });
  });
  it('short: rota solo si la entrada está sobre el techo (espejo exacto)', () => {
    expect(checkZoneIntact('short', 100.01, zone, DEFAULT_CONFIG)).toMatchObject({ pass: false, filter: 'brokenZone' });
    expect(checkZoneIntact('short', 100, zone, DEFAULT_CONFIG)).toEqual({ pass: true });
    expect(checkZoneIntact('short', 60, zone, DEFAULT_CONFIG)).toEqual({ pass: true });
  });
  it('apagado: no rechaza', () => {
    expect(checkZoneIntact('long', 50, zone, cfgWith({ rejectBrokenZone: false }))).toEqual({ pass: true });
  });
});

describe('R mínimo', () => {
  it('desactivado por defecto', () => {
    expect(checkMinR(0.0001, 100, 2, DEFAULT_CONFIG)).toEqual({ pass: true });
  });
  it('en ATR: el borde es inclusivo', () => {
    const c = cfgWith({ minRAtr: 0.5 }); // atr 2 -> R >= 1
    expect(checkMinR(0.99, 100, 2, c)).toMatchObject({ pass: false, filter: 'minRAtr' });
    expect(checkMinR(1, 100, 2, c)).toEqual({ pass: true });
  });
  it('en múltiplos del costo: costo ida y vuelta <= 1/mult de R', () => {
    // entrada 100000, 7.5 bps por lado -> ida y vuelta = 150; mult 10 -> R >= 1500
    const c = cfgWith({ minRCostMult: 10 });
    expect(checkMinR(1499, 100_000, 500, c)).toMatchObject({ pass: false, filter: 'minRCost' });
    expect(checkMinR(1500, 100_000, 500, c)).toEqual({ pass: true });
  });
  it('el costo supuesto es un parámetro', () => {
    const c = cfgWith({ minRCostMult: 10, costBpsPerSide: 15 }); // ida y vuelta = 300 -> R >= 3000
    expect(checkMinR(2999, 100_000, 500, c)).toMatchObject({ pass: false });
    expect(checkMinR(3000, 100_000, 500, c)).toEqual({ pass: true });
  });
  it('con los dos activos exige ambos', () => {
    const c = cfgWith({ minRAtr: 1, minRCostMult: 5 }); // atr 500 -> R>=500; costo 150*5 -> R>=750
    expect(checkMinR(600, 100_000, 500, c)).toMatchObject({ pass: false, filter: 'minRCost' });
    expect(checkMinR(400, 100_000, 500, c)).toMatchObject({ pass: false, filter: 'minRAtr' });
    expect(checkMinR(800, 100_000, 500, c)).toEqual({ pass: true });
  });
});
