import { describe, expect, it } from 'vitest';
import { VALUATION_CONFIG as CFG, type ValuationConfig } from '../src/core/config';
import { addDays, daysBetween, isIsoDate, monthEndsBefore } from '../src/core/dates';
import { classify, evaluate, impliedGrowth, median, monthlyHistory, percentileOf, type EvaluateInput } from '../src/core/valuation/evaluate';
import { DEBT, instant, knownBefore, ttm, type Fact } from '../src/core/valuation/facts';
import { closeAtOrBefore, pointAt, sharesPerUnitAt, splitFactorAfter, type PriceSeries } from '../src/core/valuation/point';
import { asFacts, entry, makeCloses, makeFacts, type CompanySpec } from './valuation.fixtures';

const P = CFG.periods;
const AS_OF = '2026-12-16';
const TODAY = '2026-12-15';
const steady: CompanySpec = { from: 2013, to: 2026, netIncome: () => 100 };
/** precio mensual 100, 101, … 219 (el mes i vale 100 + i): con ganancia 100 y 10 acciones, P/E = precio / 10 */
const rising = (todayPrice: number): PriceSeries => ({ closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, TODAY, todayPrice), splits: [] });
const input = (over: Partial<EvaluateInput> = {}): EvaluateInput => ({
  entry: entry(),
  facts: asFacts(makeFacts(steady)),
  prices: rising(150),
  riskFree: 0.045,
  asOf: AS_OF,
  ...over,
});
const withCfg = (over: Partial<ValuationConfig>): ValuationConfig => ({ ...CFG, ...over });

describe('fechas', () => {
  it('fines de mes estrictamente anteriores, sin el mes de la fecha', () => {
    expect(monthEndsBefore('2026-12-16', 3)).toEqual(['2026-09-30', '2026-10-31', '2026-11-30']);
    expect(monthEndsBefore('2026-11-30', 1)).toEqual(['2026-10-31']);
    expect(monthEndsBefore('2024-03-01', 2)).toEqual(['2024-01-31', '2024-02-29']);
    expect(monthEndsBefore('2026-12-16', 120)).toHaveLength(120);
    expect(monthEndsBefore('2026-12-16', 120)[0]).toBe('2016-12-31');
  });
  it('valida el formato y el calendario', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-2-3')).toBe(false);
    expect(() => addDays('basura', 1)).toThrow(/fecha inválida/);
    expect(daysBetween('2026-01-01', '2026-03-01')).toBe(59);
  });
});

describe('cifras a una fecha (sin mirar el futuro)', () => {
  const f = (o: Partial<Fact> & Pick<Fact, 'end' | 'val' | 'filed'>): Fact => ({ form: '10-Q', ...o });

  it('knownBefore deja solo lo presentado estrictamente antes', () => {
    const facts = asFacts({ X: [f({ end: '2026-03-31', val: 1, filed: '2026-05-01' }), f({ end: '2026-06-30', val: 2, filed: '2026-08-01' })] });
    expect(knownBefore(facts, '2026-08-01').X).toHaveLength(1);
    expect(knownBefore(facts, '2026-08-02').X).toHaveLength(2);
    expect(knownBefore(facts, '2026-05-01').X).toBeUndefined();
  });

  it('ttm = anual + acumulado actual − acumulado del año anterior', () => {
    const facts = asFacts(makeFacts({ from: 2024, to: 2026, netIncome: (y) => (y === 2024 ? 400 : y === 2025 ? 800 : 1200) }));
    // con el 10-Q de jun-2026: 800 + 600 − 400 = 1000
    const v = ttm(knownBefore(facts, '2026-09-01'), ['NetIncomeLoss'], P);
    expect(v).toMatchObject({ value: 1000, end: '2026-06-30', basis: 'ttm' });
    // antes del 10-K de 2025 (presentado el 2026-02-19) se usa el 9 meses de 2025
    const w = ttm(knownBefore(facts, '2026-02-19'), ['NetIncomeLoss'], P);
    expect(w).toMatchObject({ value: 400 + 600 - 300, end: '2025-09-30' });
    expect(ttm(knownBefore(facts, '2026-02-20'), ['NetIncomeLoss'], P)).toMatchObject({ value: 800, end: '2025-12-31' });
  });

  it('una reexpresión presentada después no cambia el pasado', () => {
    const facts = makeFacts({ from: 2024, to: 2025, netIncome: () => 100 });
    facts.NetIncomeLoss!.push({ start: '2025-01-01', end: '2025-12-31', val: 9999, form: '10-K/A', filed: '2026-06-01' });
    expect(ttm(knownBefore(asFacts(facts), '2026-05-31'), ['NetIncomeLoss'], P)?.value).toBe(100);
    expect(ttm(knownBefore(asFacts(facts), '2026-06-02'), ['NetIncomeLoss'], P)?.value).toBe(9999);
  });

  it('emisor extranjero: solo anual, base "annual"', () => {
    const facts = asFacts(makeFacts({ from: 2023, to: 2025, netIncome: () => 50, reporting: 'annual' }));
    expect(ttm(facts, ['NetIncomeLoss'], P)).toMatchObject({ value: 50, end: '2025-12-31', basis: 'annual' });
  });

  it('recetas de balance: la fecha más reciente con todos los obligatorios', () => {
    const facts = asFacts({
      LongTermDebt: [f({ end: '2025-12-31', val: 100, filed: '2026-02-01' }), f({ end: '2026-03-31', val: 120, filed: '2026-05-01' })],
      ShortTermBorrowings: [f({ end: '2026-03-31', val: 5, filed: '2026-05-01' })],
    });
    expect(instant(facts, DEBT)).toEqual({ value: 125, end: '2026-03-31' });
    expect(instant(knownBefore(facts, '2026-04-01'), DEBT)).toEqual({ value: 100, end: '2025-12-31' });
    expect(instant(asFacts({}), DEBT)).toBeUndefined();
  });
});

describe('precios, desdoblamientos y ADRs', () => {
  const closes = [
    { date: '2026-11-27', close: 10 },
    { date: '2026-12-01', close: 11 },
  ];
  it('último cierre <= fecha, con tope de días', () => {
    expect(closeAtOrBefore(closes, '2026-11-30', 7)?.close).toBe(10);
    expect(closeAtOrBefore(closes, '2026-12-01', 7)?.close).toBe(11);
    expect(closeAtOrBefore(closes, '2026-11-26', 7)).toBeUndefined();
    expect(closeAtOrBefore(closes, '2026-12-09', 7)).toBeUndefined();
    expect(closeAtOrBefore([], '2026-12-09', 7)).toBeUndefined();
  });

  it('factor de desdoblamientos posteriores y acciones por unidad a una fecha', () => {
    const splits = [
      { date: '2020-08-31', ratio: 4 },
      { date: '2024-06-10', ratio: 10 },
    ];
    expect(splitFactorAfter(splits, '2019-01-01')).toBe(40);
    expect(splitFactorAfter(splits, '2020-08-31')).toBe(10);
    expect(splitFactorAfter(splits, '2025-01-01')).toBe(1);
    const e = entry({ sharesPerUnit: [{ value: 1 }, { since: '2026-08-01', value: 10 }] });
    expect(sharesPerUnitAt(e, '2026-07-31')).toBe(1);
    expect(sharesPerUnitAt(e, '2026-08-01')).toBe(10);
    expect(() => sharesPerUnitAt(entry({ sharesPerUnit: [{ since: '2020-01-01', value: 2 }] }), '2019-01-01')).toThrow(/no cubre/);
  });

  it('un desdoblamiento 4:1 no deforma la historia (capitalización coherente)', () => {
    // 10 acciones informadas en 2020 y 40 desde 2021 (desdoblamiento el 2021-01-15: entre esa fecha y el 10-K de febrero
    // la última carátula conocida todavía dice 10). Precio ajustado constante en la base actual: el P/E tiene que ser constante
    const facts = asFacts(makeFacts({ ...steady, shares: (y) => (y <= 2020 ? 10 : 40) }));
    const prices: PriceSeries = { closes: makeCloses(AS_OF, 120, () => 25, TODAY, 25), splits: [{ date: '2021-01-15', ratio: 4 }] };
    const { values, summary } = monthlyHistory(entry(), facts, prices, AS_OF, CFG);
    expect(summary.valid).toBe(120);
    expect(new Set(values)).toEqual(new Set([10]));
    // sin el desdoblamiento la historia saldría 4 veces más barata antes de 2021
    const broken = monthlyHistory(entry(), facts, { ...prices, splits: [] }, AS_OF, CFG);
    expect(new Set(broken.values).size).toBeGreaterThan(1);
  });

  it('ADR cuyo ratio cambia (ordinarias 10:1, el ADR no se desdobla)', () => {
    const facts = asFacts(makeFacts({ ...steady, shares: (y) => (y <= 2022 ? 10 : 100) }));
    const e = entry({ sharesPerUnit: [{ value: 1 }, { since: '2022-12-01', value: 10 }] });
    const prices: PriceSeries = { closes: makeCloses(AS_OF, 120, () => 30, TODAY, 30), splits: [] };
    const { values } = monthlyHistory(e, facts, prices, AS_OF, CFG);
    expect(new Set(values)).toEqual(new Set([3]));
  });
});

describe('percentil, umbrales e histéresis', () => {
  it('percentil y mediana', () => {
    expect(percentileOf([1, 2, 3, 4], 2)).toBe(0.5);
    expect(percentileOf([1, 2, 3, 4], 0)).toBe(0);
    expect(percentileOf([1, 2, 3, 4], 9)).toBe(1);
    expect(() => percentileOf([], 1)).toThrow();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it('umbrales exactos', () => {
    expect(classify(0.25, undefined, CFG)).toBe('barata');
    expect(classify(0.2501, undefined, CFG)).toBe('normal');
    expect(classify(0.75, undefined, CFG)).toBe('cara');
    expect(classify(0.7499, undefined, CFG)).toBe('normal');
  });

  it('histéresis de 5 puntos para salir', () => {
    expect(classify(0.3, 'barata', CFG)).toBe('barata');
    expect(classify(0.3001, 'barata', CFG)).toBe('normal');
    expect(classify(0.7, 'cara', CFG)).toBe('cara');
    expect(classify(0.6999, 'cara', CFG)).toBe('normal');
    // para entrar no hay banda
    expect(classify(0.3, 'normal', CFG)).toBe('normal');
    expect(classify(0.3, 'sin_datos', CFG)).toBe('normal');
    // de barata a cara de golpe
    expect(classify(0.9, 'barata', CFG)).toBe('cara');
  });

  it('crecimiento implícito (Gordon)', () => {
    expect(impliedGrowth(0.04, 0.045, 0.03)).toBeCloseTo((0.075 - 0.04) / 1.04, 12);
    expect(impliedGrowth(0, 0.045, 0.03)).toBeNull();
    expect(impliedGrowth(-0.01, 0.045, 0.03)).toBeNull();
    expect(impliedGrowth(0.04, null, 0.03)).toBeNull();
    expect(impliedGrowth(null, 0.045, 0.03)).toBeNull();
  });
});

describe('evaluate', () => {
  it('barata, normal y cara frente a su propia historia', () => {
    // P/E de hoy = precio/10; historia 10,0 … 21,9
    const cheap = evaluate(input({ prices: rising(115) }), CFG);
    expect(cheap.verdict).toBe('barata');
    expect(cheap.percentile).toBeCloseTo(16 / 120, 12);
    expect(cheap.current).toBeCloseTo(11.5, 12);
    expect(cheap.history).toMatchObject({ window: 120, valid: 120 });
    expect(cheap.history.median).toBeCloseTo(15.95, 12);
    expect(evaluate(input({ prices: rising(150) }), CFG).verdict).toBe('normal');
    expect(evaluate(input({ prices: rising(200) }), CFG).verdict).toBe('cara');
  });

  it('la histéresis usa la categoría anterior', () => {
    // percentil 33/120 = 0,275: normal sin historia, barata si venía barata
    expect(evaluate(input({ prices: rising(132) }), CFG).verdict).toBe('normal');
    expect(evaluate(input({ prices: rising(132), previous: 'barata' }), CFG).verdict).toBe('barata');
  });

  it('múltiplos de hoy, configVersion y crecimiento implícito', () => {
    const ev = evaluate(input({ prices: rising(150) }), CFG);
    expect(ev.today).toMatchObject({ priceDate: TODAY, price: 150, marketCap: 1500, ev: 1650, basis: 'ttm', periodEnd: '2026-09-30' });
    expect(ev.today?.evEbitda).toBeCloseTo(1650 / 170, 12);
    expect(ev.today?.pb).toBe(3);
    expect(ev.today?.fcfYield).toBeCloseTo(110 / 1500, 12);
    expect(ev.impliedGrowth).toBeCloseTo(impliedGrowth(110 / 1500, 0.045, 0.03)!, 12);
    expect(ev.configVersion).toMatch(/^val1-[0-9a-f]{8}$/);
    expect(evaluate(input(), withCfg({ hysteresis: 0.06 })).configVersion).not.toBe(ev.configVersion);
    expect(ev.flags).toEqual([]);
  });

  it('EV/EBITDA como múltiplo principal', () => {
    const ev = evaluate(input({ entry: entry({ primary: 'ev_ebitda' }), prices: rising(115) }), CFG);
    expect(ev.primary).toBe('ev_ebitda');
    expect(ev.current).toBeCloseTo((1150 + 150) / 170, 12);
    expect(ev.verdict).toBe('barata');
  });

  it('sin datos: ganancia de hoy <= 0', () => {
    const facts = asFacts(makeFacts({ ...steady, netIncome: (y) => (y === 2026 ? -400 : 100) }));
    const ev = evaluate(input({ facts }), CFG);
    expect(ev.verdict).toBe('sin_datos');
    expect(ev.reason).toEqual({ kind: 'current_not_computable', cause: 'non_positive' });
    expect(ev.flags).toContainEqual({ kind: 'negative_income' });
  });

  it('sin datos: sin precio reciente', () => {
    const prices: PriceSeries = { closes: makeCloses(AS_OF, 120, () => 100, '2026-12-01', 100), splits: [] };
    expect(evaluate(input({ prices }), CFG).reason).toEqual({ kind: 'no_price' });
  });

  it('sin datos: sin cifras presentadas', () => {
    expect(evaluate(input({ facts: asFacts({}) }), CFG).reason).toEqual({ kind: 'current_not_computable', cause: 'no_facts' });
  });

  it('EV/EBITDA sin deuda informada: sin datos y alerta', () => {
    const facts = asFacts(makeFacts({ ...steady, debt: null }));
    const ev = evaluate(input({ facts, entry: entry({ primary: 'ev_ebitda' }) }), CFG);
    expect(ev.reason).toEqual({ kind: 'current_not_computable', cause: 'missing_balance' });
    expect(ev.flags).toContainEqual({ kind: 'missing_balance' });
  });

  it('meses con ganancia <= 0 quedan fuera; más del 20 % fuera = sin datos', () => {
    // 2018 y 2019 con pérdidas: los TTM negativos dejan afuera unos 2 años
    const facts = asFacts(makeFacts({ ...steady, netIncome: (y) => (y === 2018 || y === 2019 ? -100 : 100) }));
    const ev = evaluate(input({ facts }), CFG);
    expect(ev.history.excluded.non_positive).toBeGreaterThan(24);
    expect(ev.verdict).toBe('sin_datos');
    expect(ev.reason).toMatchObject({ kind: 'too_many_excluded', window: 120 });
    // un solo año malo (12 meses de TTM negativo, < 20 %) sí se evalúa
    const one = evaluate(input({ facts: asFacts(makeFacts({ ...steady, netIncome: (y) => (y === 2018 ? -400 : 100) })) }), CFG);
    expect(one.history.excluded.non_positive).toBeGreaterThan(0);
    expect(one.history.excluded.non_positive).toBeLessThanOrEqual(24);
    expect(one.verdict).not.toBe('sin_datos');
  });

  it('historia corta (empresa nueva en bolsa) = sin datos', () => {
    const prices: PriceSeries = { closes: makeCloses(AS_OF, 70, (_d, i) => 100 + i, TODAY, 150), splits: [] };
    const ev = evaluate(input({ prices }), CFG);
    expect(ev.history.excluded.no_price).toBe(50);
    expect(ev.reason).toMatchObject({ kind: 'too_many_excluded', excluded: 50 });
    // borde: 24 de 120 fuera (20 % justo) se evalúa; 25 no
    const p96: PriceSeries = { closes: makeCloses(AS_OF, 96, (_d, i) => 100 + i, TODAY, 150), splits: [] };
    expect(evaluate(input({ prices: p96 }), CFG).verdict).not.toBe('sin_datos');
    const p95: PriceSeries = { closes: makeCloses(AS_OF, 95, (_d, i) => 100 + i, TODAY, 150), splits: [] };
    expect(evaluate(input({ prices: p95 }), CFG).reason).toEqual({ kind: 'too_many_excluded', excluded: 25, window: 120, maxFraction: 0.2 });
    // con el tope de excluidos relajado, decide el mínimo de 60 meses válidos
    const prices59: PriceSeries = { closes: makeCloses(AS_OF, 59, (_d, i) => 100 + i, TODAY, 150), splits: [] };
    expect(evaluate(input({ prices: prices59 }), withCfg({ maxExcludedFraction: 1 })).reason).toEqual({ kind: 'short_history', valid: 59, min: 60 });
    const prices60: PriceSeries = { closes: makeCloses(AS_OF, 60, (_d, i) => 100 + i, TODAY, 150), splits: [] };
    expect(evaluate(input({ prices: prices60 }), withCfg({ maxExcludedFraction: 1 })).verdict).not.toBe('sin_datos');
  });

  it('cada mes usa solo cifras ya presentadas a esa fecha', () => {
    // ganancia de 2025 enorme: el fin de ene-2026 todavía no conoce el 10-K (presentado el 2026-02-19)
    const facts = asFacts(makeFacts({ ...steady, netIncome: (y) => (y >= 2025 ? 1000 : 100) }));
    const jan = pointAt(entry(), facts, { date: '2026-01-30', close: 100 }, [], CFG);
    const feb = pointAt(entry(), facts, { date: '2026-02-27', close: 100 }, [], CFG);
    // ene: anual 2024 (100) + 9M 2025 (750) − 9M 2024 (75) = 775; feb: anual 2025 = 1000
    expect(jan.ok && jan.point.pe).toBeCloseTo(1000 / 775, 12);
    expect(feb.ok && feb.point.pe).toBeCloseTo(1, 12);
    // presentado el mismo día del cierre: todavía no cuenta
    const same = pointAt(entry(), facts, { date: '2026-02-19', close: 100 }, [], CFG);
    expect(same.ok && same.point.pe).toBeCloseTo(1000 / 775, 12);
  });

  it('datos futuros basura no cambian nada', () => {
    const base = input({ prices: rising(130) });
    const clean = evaluate(base, CFG);
    const facts = makeFacts(steady);
    for (const tag of Object.keys(facts)) {
      facts[tag]!.push(
        { start: '2026-01-01', end: '2026-12-31', val: -1e12, form: '10-K', filed: '2026-12-16' },
        { start: '2025-01-01', end: '2025-12-31', val: 1e15, form: '10-K/A', filed: '2027-01-05' },
        { end: '2026-12-15', val: 1e15, form: '10-Q', filed: '2026-12-20' },
      );
    }
    const prices: PriceSeries = {
      closes: [...base.prices.closes, { date: '2026-12-17', close: 1e9 }, { date: '2026-12-31', close: -5 }, { date: '2027-03-01', close: 0 }],
      splits: [],
    };
    expect(evaluate({ ...base, facts: asFacts(facts), prices }, CFG)).toEqual(clean);
  });
});

describe('alertas de calidad de datos (§8)', () => {
  const flagsOf = (spec: Partial<CompanySpec>, over: Partial<EvaluateInput> = {}) =>
    evaluate(input({ facts: asFacts(makeFacts({ ...steady, ...spec })), ...over }), CFG).flags.map((f) => f.kind);

  it('solo anual (20-F)', () => {
    const ev = evaluate(input({ facts: asFacts(makeFacts({ ...steady, reporting: 'annual' })) }), CFG);
    expect(ev.flags).toContainEqual({ kind: 'annual_only', periodEnd: '2025-12-31' });
    expect(ev.today?.basis).toBe('annual');
  });

  it('tasa de impuesto fuera de [0 %, 45 %], en los bordes no', () => {
    expect(flagsOf({ pretax: () => 200, tax: () => 100 })).toContain('tax_rate');
    expect(flagsOf({ pretax: () => 200, tax: () => -10 })).toContain('tax_rate');
    expect(flagsOf({ pretax: () => 200, tax: () => 90 })).not.toContain('tax_rate');
    expect(flagsOf({ pretax: () => 200, tax: () => 0 })).not.toContain('tax_rate');
  });

  it('flujo operativo que cambió >= 50 % en un año', () => {
    expect(flagsOf({ ocf: (y) => (y === 2025 ? 300 : 200) })).toContain('ocf_jump');
    expect(flagsOf({ ocf: (y) => (y === 2025 ? 100 : 200) })).toContain('ocf_jump');
    expect(flagsOf({ ocf: (y) => (y === 2025 ? 290 : 200) })).not.toContain('ocf_jump');
  });

  it('acciones que cambiaron >= 5 % en un año', () => {
    expect(flagsOf({ shares: (y) => (y >= 2026 ? 10.5 : 10) })).toContain('shares_jump');
    expect(flagsOf({ shares: (y) => (y >= 2026 ? 10.4 : 10) })).not.toContain('shares_jump');
  });

  it('datos viejos: > 140 días (trimestrales) y > 480 (solo anual) desde el fin del período', () => {
    // último período 2026-09-30: a 140 días justos no, a 141 sí
    const at = (asOf: string) => input({ asOf, prices: { closes: makeCloses(asOf, 120, (_d, i) => 100 + i, addDays(asOf, -1), 150), splits: [] } });
    const facts = asFacts(makeFacts({ ...steady, to: 2026, lagA: 400 }));
    const d140 = addDays('2026-09-30', 140);
    expect(evaluate({ ...at(d140), facts }, CFG).flags.map((f) => f.kind)).not.toContain('stale');
    expect(evaluate({ ...at(addDays(d140, 1)), facts }, CFG).flags).toContainEqual({ kind: 'stale', days: 141, limit: 140 });
    const annual = asFacts(makeFacts({ ...steady, to: 2025, reporting: 'annual' }));
    expect(evaluate({ ...at(addDays('2025-12-31', 480)), facts: annual }, CFG).flags.map((f) => f.kind)).not.toContain('stale');
    expect(evaluate({ ...at(addDays('2025-12-31', 481)), facts: annual }, CFG).flags.map((f) => f.kind)).toContain('stale');
  });
});
