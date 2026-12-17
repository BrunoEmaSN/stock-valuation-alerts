import { describe, expect, it } from 'vitest';
import { DEFAULT_VALUATION, rulesVersion, DEFAULT_CONFIG, valuationVersion } from '../src/core/config';
import { classify, computeMultiples, evaluate, impliedGrowth, percentileOf } from '../src/core/valuation/evaluate';
import { CASH, DEBT, instant, latestInstant, ttm, type Fact, type FactsByTag } from '../src/core/valuation/facts';
import { buildSnapshot, closeAtOrBefore, type PricePoint, type ValuationSnapshot, type WatchEntry } from '../src/core/valuation/snapshot';

const cfg = DEFAULT_VALUATION;
const F = (start: string | undefined, end: string, val: number, filed = '2099-01-01', form = '10-K'): Fact => ({
  ...(start ? { start } : {}),
  end,
  val,
  form,
  filed,
});
const T = (d: string) => Date.parse(`${d}T00:00:00Z`);

describe('ttm: últimos 12 meses', () => {
  it('anual + acumulado actual − acumulado del año anterior', () => {
    const facts: FactsByTag = {
      NetIncomeLoss: [F('2024-01-01', '2024-12-31', 100), F('2024-01-01', '2024-09-30', 70), F('2025-01-01', '2025-09-30', 90)],
    };
    expect(ttm(facts, ['NetIncomeLoss'])).toEqual({ value: 120, end: '2025-09-30', basis: 'ttm', tag: 'NetIncomeLoss' });
  });

  it('elige el ACUMULADO, no el trimestre suelto de 3 meses que termina en la misma fecha', () => {
    const facts: FactsByTag = {
      NetIncomeLoss: [
        F('2024-01-01', '2024-12-31', 100),
        F('2024-01-01', '2024-06-30', 40),
        F('2025-01-01', '2025-06-30', 60),
        F('2025-04-01', '2025-06-30', 35), // trimestre suelto: no empieza al día siguiente del cierre anual
      ],
    };
    expect(ttm(facts, ['NetIncomeLoss'])?.value).toBe(120);
  });

  it('sin trimestrales posteriores (emisor extranjero) devuelve el anual marcado como tal', () => {
    const facts: FactsByTag = { ProfitLossAttributableToOwnersOfParent: [F('2025-01-01', '2025-12-31', -826, '2026-03-26', '20-F')] };
    expect(ttm(facts, ['NetIncomeLoss', 'ProfitLossAttributableToOwnersOfParent'])).toMatchObject({ value: -826, basis: 'annual' });
  });

  it('si falta el acumulado comparable del año anterior, no inventa: usa el anual', () => {
    const facts: FactsByTag = { NetIncomeLoss: [F('2024-01-01', '2024-12-31', 100), F('2025-01-01', '2025-09-30', 90)] };
    expect(ttm(facts, ['NetIncomeLoss'])).toMatchObject({ value: 100, basis: 'ttm', end: '2024-12-31' });
  });

  it('el mismo período repetido en varios informes: gana el presentado último (reexpresión)', () => {
    const facts: FactsByTag = { NetIncomeLoss: [F('2024-01-01', '2024-12-31', 100, '2025-02-01'), F('2024-01-01', '2024-12-31', 95, '2026-02-01')] };
    expect(ttm(facts, ['NetIncomeLoss'])?.value).toBe(95);
  });

  it('entre conceptos alternativos gana el de dato más reciente (las empresas cambian de concepto con los años)', () => {
    const facts: FactsByTag = {
      Revenues: [F('2020-01-01', '2020-12-31', 10)],
      RevenueFromContractWithCustomerExcludingAssessedTax: [F('2024-01-01', '2024-12-31', 50)],
    };
    expect(ttm(facts, ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax'])?.value).toBe(50);
  });

  it('sin datos: undefined', () => {
    expect(ttm({}, ['NetIncomeLoss'])).toBeUndefined();
  });
});

describe('valores de balance', () => {
  const facts: FactsByTag = {
    LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities: [F(undefined, '2024-12-31', 40), F(undefined, '2025-12-31', 42)],
    NotesAndLoansPayable: [F(undefined, '2025-12-31', 2)],
    Borrowings: [F(undefined, '2023-12-31', 99)],
    CashAndCashEquivalentsAtCarryingValue: [F(undefined, '2025-12-31', 10)],
    ShortTermInvestments: [F(undefined, '2025-12-31', 3)],
  };
  it('suma obligatorios + opcionales a la fecha más reciente', () => {
    expect(instant(facts, DEBT)).toEqual({ value: 44, end: '2025-12-31' });
    expect(instant(facts, CASH)).toEqual({ value: 13, end: '2025-12-31' });
  });
  it('a una fecha pedida; un opcional faltante cuenta 0', () => {
    expect(instant(facts, DEBT, '2024-12-31')).toEqual({ value: 40, end: '2024-12-31' });
  });
  it('si la receta preferida no tiene esa fecha, prueba la siguiente', () => {
    expect(instant(facts, DEBT, '2023-12-31')).toEqual({ value: 99, end: '2023-12-31' });
    expect(instant(facts, DEBT, '2019-12-31')).toBeUndefined();
  });
  it('acciones: último valor y el de ~1 año antes', () => {
    const s: FactsByTag = { EntityCommonStockSharesOutstanding: [F(undefined, '2025-01-28', 100), F(undefined, '2025-07-28', 100), F(undefined, '2026-01-28', 1000)] };
    expect(latestInstant(s, 'EntityCommonStockSharesOutstanding')).toEqual({ value: 1000, end: '2026-01-28', yearBefore: 100 });
  });
});

describe('closeAtOrBefore: sin mirar el futuro', () => {
  const p: PricePoint[] = [
    { t: T('2024-12-30'), close: 10 },
    { t: T('2024-12-31'), close: 11 },
    { t: T('2025-01-02'), close: 999 },
  ];
  it('usa el último cierre a esa fecha, nunca uno posterior', () => {
    expect(closeAtOrBefore(p, T('2024-12-31') + 1000)).toBe(11);
    expect(closeAtOrBefore(p, T('2025-01-01'))).toBe(11);
    expect(closeAtOrBefore(p, T('2024-01-01'))).toBeUndefined();
  });
});

/** Empresa sintética de 6 ejercicios con EPS = 1 y precio de fin de año 10..15 (P/E 10..15). */
function company(o: { sharesPerUnit?: number; tax?: number; ocfLast?: number; sharesNow?: number; ni?: number } = {}) {
  const years = [2020, 2021, 2022, 2023, 2024, 2025];
  const ann = (val: (y: number) => number) => years.map((y) => F(`${y}-01-01`, `${y}-12-31`, val(y)));
  const inst = (val: number) => years.map((y) => F(undefined, `${y}-12-31`, val));
  const facts: FactsByTag = {
    NetIncomeLoss: ann((y) => (y === 2025 && o.ni !== undefined ? o.ni : 100)),
    EarningsPerShareDiluted: ann(() => 1),
    WeightedAverageNumberOfDilutedSharesOutstanding: ann(() => 100),
    OperatingIncomeLoss: ann(() => 150),
    DepreciationDepletionAndAmortization: ann(() => 50),
    NetCashProvidedByUsedInOperatingActivities: ann((y) => (y === 2025 && o.ocfLast !== undefined ? o.ocfLast : 160)),
    PaymentsToAcquirePropertyPlantAndEquipment: ann(() => 60),
    IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest: ann(() => 125),
    IncomeTaxExpenseBenefit: ann(() => (o.tax ?? 25)),
    Revenues: ann(() => 1000),
    LongTermDebt: inst(300),
    CashAndCashEquivalentsAtCarryingValue: inst(100),
    StockholdersEquity: inst(500),
    EntityCommonStockSharesOutstanding: [F(undefined, '2025-01-31', 100), F(undefined, '2026-01-31', o.sharesNow ?? 100)],
  };
  const prices: PricePoint[] = years.map((y, i) => ({ t: T(`${y}-12-31`), close: 10 + i }));
  const entry: WatchEntry = { ticker: 'XX', name: 'Ejemplo', cik: '1', primary: 'pe', sharesPerUnit: o.sharesPerUnit ?? 1, riskPremium: 0.03 };
  return { facts, prices, entry };
}

describe('buildSnapshot', () => {
  it('cifras, historia de múltiplos y sin alertas en una empresa sana', () => {
    const { facts, prices, entry } = company();
    const s = buildSnapshot(entry, facts, prices, cfg, T('2026-02-01'));
    expect(s).toMatchObject({ netIncome: 100, ebitda: 200, fcf: 100, debt: 300, cash: 100, equity: 500, shares: 100, basis: 'ttm', periodEnd: '2025-12-31' });
    expect(s.history.map((h) => h.pe)).toEqual([10, 11, 12, 13, 14, 15]);
    // EV/EBITDA 2020 = (10·100 + 300 − 100) / 200 = 6
    expect(s.history[0]?.evEbitda).toBeCloseTo(6);
    expect(s.flags).toEqual([]);
  });

  it('ADR: el P/E histórico usa EPS × acciones por unidad', () => {
    const { facts, prices, entry } = company({ sharesPerUnit: 10 });
    const s = buildSnapshot(entry, facts, prices, cfg, T('2026-02-01'));
    expect(s.history[0]?.pe).toBeCloseTo(1); // 10 / (1 × 10)
  });

  it('alertas: impuesto atípico, ganancia negativa, salto del flujo operativo, cambio de acciones', () => {
    const { facts, prices, entry } = company({ tax: 200, ni: -50, ocfLast: 40, sharesNow: 1000 });
    const flags = buildSnapshot(entry, facts, prices, cfg, T('2026-02-01')).flags.join('\n');
    expect(flags).toMatch(/Tasa de impuesto atípica \(160 %\)/);
    expect(flags).toMatch(/Ganancia neta negativa/);
    expect(flags).toMatch(/flujo operativo del último ejercicio cambió -75 %/);
    expect(flags).toMatch(/cantidad de acciones cambió 900 %/);
  });

  it('sin acciones en circulación o sin ganancias/ventas: error explícito', () => {
    const { facts, prices, entry } = company();
    const { EntityCommonStockSharesOutstanding: _s, ...noShares } = facts;
    expect(() => buildSnapshot(entry, noShares, prices, cfg, 0)).toThrow(/acciones en circulación/);
    expect(() => buildSnapshot(entry, { EntityCommonStockSharesOutstanding: facts.EntityCommonStockSharesOutstanding ?? [] }, prices, cfg, 0)).toThrow(/ganancias ni ventas/);
  });

  it('la historia no usa precios posteriores al cierre de cada ejercicio (datos futuros basura no la cambian)', () => {
    const { facts, prices, entry } = company();
    const junk = [...prices, { t: T('2026-01-15'), close: 1e9 }];
    expect(buildSnapshot(entry, facts, junk, cfg, 0).history).toEqual(buildSnapshot(entry, facts, prices, cfg, 0).history);
  });
});

const snap = (o: Partial<ValuationSnapshot> = {}): ValuationSnapshot => ({
  v: 1,
  ticker: 'XX',
  name: 'Ejemplo',
  cik: '1',
  primary: 'pe',
  sharesPerUnit: 1,
  riskPremium: 0.03,
  periodEnd: '2026-09-30',
  basis: 'ttm',
  revenue: 1000,
  operatingIncome: 150,
  netIncome: 100,
  ebitda: 200,
  fcf: 50,
  debt: 300,
  cash: 100,
  equity: 500,
  shares: 100,
  history: [10, 12, 14, 16, 18, 20, 22, 24].map((pe, i) => ({ year: 2016 + i, pe, evEbitda: pe / 2 })),
  flags: [],
  builtAt: 0,
  ...o,
});
const NOW = T('2026-12-17');

describe('evaluate', () => {
  it('múltiplos con el precio de hoy', () => {
    const m = computeMultiples(snap(), 20);
    expect(m).toMatchObject({ marketCap: 2000, ev: 2200, pe: 20, evEbitda: 11, fcfYield: 0.025, pb: 4 });
    expect(computeMultiples(snap({ sharesPerUnit: 10 }), 20).marketCap).toBe(200);
  });

  it('barata / normal / cara según el percentil frente a su propia historia', () => {
    expect(evaluate(snap(), 11, null, undefined, cfg, NOW)).toMatchObject({ verdict: 'barata', percentile: 0.125, current: 11 });
    expect(evaluate(snap(), 17, null, undefined, cfg, NOW)).toMatchObject({ verdict: 'normal', percentile: 0.5 });
    expect(evaluate(snap(), 23, null, undefined, cfg, NOW)).toMatchObject({ verdict: 'cara', percentile: 0.875 });
    expect(evaluate(snap(), 17, null, undefined, cfg, NOW).median).toBe(17);
  });

  it('EV/EBITDA como múltiplo principal (cíclicas)', () => {
    // EV/EBITDA hoy con precio 6: (600+300−100)/200 = 4 -> por debajo de toda la historia (5..12)
    expect(evaluate(snap({ primary: 'ev_ebitda' }), 6, null, undefined, cfg, NOW)).toMatchObject({ verdict: 'barata', current: 4, percentile: 0 });
  });

  it('sin datos: ganancia negativa, historia corta, sin deuda para EV', () => {
    expect(evaluate(snap({ netIncome: -5 }), 20, null, undefined, cfg, NOW)).toMatchObject({ verdict: 'sin_datos', percentile: null });
    expect(evaluate(snap({ history: snap().history.slice(0, 4) }), 20, null, undefined, cfg, NOW).reason).toMatch(/historia insuficiente: 4 de 5/);
    expect(evaluate(snap({ primary: 'ev_ebitda', debt: null }), 20, null, undefined, cfg, NOW).verdict).toBe('sin_datos');
  });

  it('avisa datos viejos según el tipo de dato (últimos 12 meses vs anual)', () => {
    expect(evaluate(snap({ periodEnd: '2026-06-30' }), 17, null, undefined, cfg, NOW).flags.join()).toMatch(/Datos viejos/);
    expect(evaluate(snap({ periodEnd: '2026-06-30', basis: 'annual' }), 17, null, undefined, cfg, NOW).flags).toEqual([]);
    expect(evaluate(snap({ periodEnd: '2025-06-30', basis: 'annual' }), 17, null, undefined, cfg, NOW).flags.join()).toMatch(/Datos viejos/);
  });
});

describe('classify: umbrales e histéresis (simétrica)', () => {
  it('umbrales', () => {
    expect(classify(0.25, undefined, cfg)).toBe('barata');
    expect(classify(0.26, undefined, cfg)).toBe('normal');
    expect(classify(0.75, undefined, cfg)).toBe('cara');
    expect(classify(0.74, undefined, cfg)).toBe('normal');
  });
  it('para salir de barata o cara hay que cruzar el umbral + la banda', () => {
    expect(classify(0.29, 'barata', cfg)).toBe('barata');
    expect(classify(0.31, 'barata', cfg)).toBe('normal');
    expect(classify(0.71, 'cara', cfg)).toBe('cara');
    expect(classify(0.69, 'cara', cfg)).toBe('normal');
    expect(classify(0.29, 'normal', cfg)).toBe('normal');
    expect(classify(0.71, 'normal', cfg)).toBe('normal');
  });
});

describe('percentileOf / impliedGrowth', () => {
  it('percentil = fracción <=', () => {
    expect(percentileOf([1, 2, 3, 4], 2.5)).toBe(0.5);
    expect(percentileOf([1, 2, 3, 4], 0)).toBe(0);
    expect(percentileOf([1, 2, 3, 4], 4)).toBe(1);
  });
  it('Gordon: con y = 3,1 % y r = 8 %, g ≈ 4,75 %; nulo sin flujo positivo o sin tasa', () => {
    expect(impliedGrowth(0.031, 0.05, 0.03)).toBeCloseTo((0.08 - 0.031) / 1.031, 10);
    expect(impliedGrowth(-0.01, 0.05, 0.03)).toBeNull();
    expect(impliedGrowth(0.03, null, 0.03)).toBeNull();
  });
});

describe('versiones', () => {
  it('la valuación no cambia la versión de las reglas de tendencia', () => {
    expect(rulesVersion(DEFAULT_CONFIG)).toMatch(/^r1-[0-9a-f]{8}$/);
    expect(valuationVersion(cfg)).toMatch(/^v1-[0-9a-f]{8}$/);
    expect(valuationVersion({ ...cfg, cheapPercentile: 0.2 })).not.toBe(valuationVersion(cfg));
  });
});
