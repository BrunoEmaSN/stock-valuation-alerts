import { describe, expect, it } from 'vitest';
import { REPORT_CONFIG, VALUATION_CONFIG, type ValuationConfig } from '../src/core/config';
import { addDays } from '../src/core/dates';
import { knownBefore, type Fact } from '../src/core/valuation/facts';
import { dcfSchedule, dcfValue, intrinsicValue } from '../src/core/valuation/intrinsic';
import { financialTables, type FinancialTables } from '../src/core/valuation/tables';
import { asFacts, makeFacts, type CompanySpec } from './valuation.fixtures';

const TODAY = '2026-12-15';
/**
 * Estos tests fijan la mecánica con el capital invertido que resta la caja y la reinversión sin adquisiciones (la
 * definición anterior, que sigue siendo una opción). El modo del curso (el de VALUATION_CONFIG) se prueba aparte.
 */
const CFG: ValuationConfig = { ...VALUATION_CONFIG, intrinsic: { ...VALUATION_CONFIG.intrinsic, reinvestmentIncludesAcquisitions: false, investedCapitalDeducts: 'cash' } };

/**
 * Empresa sintética (la misma del valor intrínseco) con lo que piden las tablas: ventas 1000 creciendo 10 % por año
 * desde 2013, intereses 8, 50 acciones diluidas, recompras 18, dividendos 27, adquisiciones 9 y deuda que baja 10 por
 * año (300 en 2013). Ganancia 100, EBIT 150, amortizaciones 20, impuestos 21 %, flujo operativo 120, capex 50,
 * pagos en acciones 10 ⇒ flujo libre 90.
 */
const base: CompanySpec = {
  from: 2013,
  to: 2026,
  netIncome: () => 100,
  capex: () => 50,
  debt: (y) => 300 - 10 * (y - 2013),
  extraFlows: {
    RevenueFromContractWithCustomerExcludingAssessedTax: (y) => 1000 * 1.1 ** (y - 2013),
    InterestExpense: () => 8,
    WeightedAverageNumberOfDilutedSharesOutstanding: () => 50,
    ShareBasedCompensation: () => 10,
    IncreaseDecreaseInAccountsReceivable: () => 5,
    IncreaseDecreaseInInventories: () => 2,
    IncreaseDecreaseInAccountsPayable: () => 3,
    PaymentsForRepurchaseOfCommonStock: () => 18,
    PaymentsOfDividends: () => 27,
    PaymentsToAcquireBusinessesNetOfCashAcquired: () => 9,
  },
  extraInstants: { OperatingLeaseLiabilityNoncurrent: () => 40, OperatingLeaseLiabilityCurrent: () => 10 },
};

const tables = (spec: Partial<CompanySpec> = {}, years = REPORT_CONFIG.years): FinancialTables =>
  financialTables(knownBefore(asFacts(makeFacts({ ...base, ...spec })), TODAY), CFG, { ...REPORT_CONFIG, years });
const last = (t: FinancialTables) => t.years[t.years.length - 1]!;

describe('tablas del informe (§6.7)', () => {
  it('los últimos 10 ejercicios presentados antes de hoy; el anterior solo sirve para las variaciones', () => {
    const t = tables();
    expect(t.years.map((r) => r.end.slice(0, 4))).toEqual(['2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025']);
    // el primero mostrado tiene variación (usa 2015, que no se muestra)
    expect(t.years[0]!.income.revenueGrowth).toBeCloseTo(0.1, 9);
    expect(tables({}, 3).years.map((r) => r.end.slice(0, 4))).toEqual(['2023', '2024', '2025']);
  });

  it('resultados: márgenes, EBITDA, tasa de impuestos y beneficio por acción', () => {
    const r = last(tables()).income;
    const rev = 1000 * 1.1 ** 12;
    expect(r.revenue).toBeCloseTo(rev, 6);
    expect(r.revenueGrowth).toBeCloseTo(0.1, 9);
    expect(r.ebit).toBe(150);
    expect(r.da).toBe(20);
    expect(r.ebitda).toBe(170);
    expect(r.ebitdaMargin).toBeCloseTo(170 / rev, 12);
    expect(r.ebitMargin).toBeCloseTo(150 / rev, 12);
    expect(r.interestExpense).toBe(8);
    expect(r.taxRate).toBeCloseTo(0.21, 12);
    expect(r.netMargin).toBeCloseTo(100 / rev, 12);
    expect(r.eps).toBeCloseTo(2, 12);
    expect(r.epsGrowth).toBeCloseTo(0, 12);
    expect(r.sharesGrowth).toBeCloseTo(0, 12);
  });

  it('retorno sobre el capital: igual que el valor intrínseco en los ejercicios que comparten', () => {
    const t = tables();
    const r = last(t).returns;
    expect(r.nopat).toBeCloseTo(118.5, 9);
    expect(r.debt).toBe(180);
    expect(r.leases).toBe(50);
    expect(r.investedCapital).toBeCloseTo(180 + 50 + 500 - 50, 9);
    expect(r.roe).toBeCloseTo(100 / 500, 12);
    const iv = intrinsicValue({ known: knownBefore(asFacts(makeFacts(base)), TODAY), price: 150, marketCap: 1500, riskFree: 0.045, riskPremium: 0.03 }, CFG);
    if (!iv.ok) throw new Error('sin valor');
    for (const y of iv.value.years) {
      const row = t.years.find((x) => x.end === y.end)!;
      expect([row.returns.roic, row.returns.reinvestmentRate, row.returns.growth]).toEqual([y.roic, y.reinvestmentRate, y.growth]);
    }
  });

  it('flujo libre: con el capex de mantenimiento, como el valor intrínseco', () => {
    const c = last(tables()).cashFlow;
    expect([c.ocf, c.capex, c.maintenanceCapex, c.expansionCapex, c.sbc, c.workingCapitalChange, c.fcf]).toEqual([120, 50, 20, 30, 10, 4, 90]);
    expect(c.fcfPerShare).toBeCloseTo(90 / 50, 12);
    expect(c.fcfMargin).toBeCloseTo(90 / (1000 * 1.1 ** 12), 12);
    expect(c.fcfGrowth).toBeCloseTo(0, 12);
    // capex menor que las amortizaciones: todo es mantenimiento, sin expansión
    const low = last(tables({ capex: () => 15 })).cashFlow;
    expect([low.maintenanceCapex, low.expansionCapex, low.fcf]).toEqual([15, 0, 120 - 15 - 10]);
  });

  it('patrimonio negativo (empresas que recompran mucho): sin ROE', () => {
    expect(last(tables({ equity: () => -100 })).returns.roe).toBeNull();
  });

  it('adónde fue el flujo libre, en fracción del flujo libre', () => {
    const a = last(tables()).allocation;
    expect(a.expansionCapex).toBeCloseTo(30 / 90, 12);
    expect(a.acquisitions).toBeCloseTo(9 / 90, 12);
    expect(a.buybacks).toBeCloseTo(18 / 90, 12);
    expect(a.netDebtRepayment).toBeCloseTo(10 / 90, 12);
    expect(a.dividends).toBeCloseTo(27 / 90, 12);
    expect(a.total).toBeCloseTo((30 + 9 + 18 + 10 + 27) / 90, 12);
    // deuda que sube = amortización negativa
    expect(last(tables({ debt: (y) => 100 + 20 * (y - 2013) })).allocation.netDebtRepayment).toBeCloseTo(-20 / 90, 12);
  });

  it('un dato que no está queda en null, nunca en 0; el total suma los que hay', () => {
    const t = last(tables({ omit: ['PaymentsToAcquireBusinessesNetOfCashAcquired', 'InterestExpense', 'ShareBasedCompensation'] }));
    expect(t.allocation.acquisitions).toBeNull();
    expect(t.income.interestExpense).toBeNull();
    expect(t.cashFlow.sbc).toBeNull();
    // sin pagos en acciones el flujo libre no los resta (igual que el valor intrínseco)
    expect(t.cashFlow.fcf).toBe(100);
    expect(t.allocation.total).toBeCloseTo((30 + 18 + 10 + 27) / 100, 12);
    const noRevenue = last(tables({ omit: ['RevenueFromContractWithCustomerExcludingAssessedTax'] }));
    expect([noRevenue.income.revenue, noRevenue.income.ebitMargin, noRevenue.cashFlow.fcfMargin, noRevenue.income.revenueGrowth]).toEqual([null, null, null, null]);
    expect(noRevenue.income.ebit).toBe(150);
  });

  it('sin capital de trabajo informado: null', () => {
    expect(last(tables({ omit: ['IncreaseDecreaseInAccountsPayable'] })).cashFlow.workingCapitalChange).toBeNull();
  });

  it('flujo libre ≤ 0: la asignación no se expresa en fracción (queda en null)', () => {
    const a = last(tables({ ocf: () => 25 })).allocation;
    expect(Object.values(a)).toEqual([null, null, null, null, null, null]);
  });

  it('variaciones solo contra el ejercicio inmediatamente anterior (sin huecos)', () => {
    const f = makeFacts(base);
    // la empresa no presentó el ejercicio 2020 (ni sus trimestrales)
    for (const tag of Object.keys(f)) f[tag] = f[tag]!.filter((x) => !x.end.startsWith('2020-'));
    const t = financialTables(knownBefore(asFacts(f), TODAY), CFG, REPORT_CONFIG);
    const y2021 = t.years.find((r) => r.end === '2021-12-31')!;
    expect(y2021.income.revenueGrowth).toBeNull();
    expect(y2021.allocation.netDebtRepayment).toBeNull();
    expect(t.years.find((r) => r.end === '2022-12-31')!.income.revenueGrowth).toBeCloseTo(0.1, 9);
  });

  it('historia corta: muestra los que hay y el primero sin variación', () => {
    const t = tables({ from: 2022 });
    expect(t.years.map((r) => r.end.slice(0, 4))).toEqual(['2022', '2023', '2024', '2025']);
    expect(t.years[0]!.income.revenueGrowth).toBeNull();
    expect(t.years[0]!.allocation.netDebtRepayment).toBeNull();
  });

  it('impuestos fuera de rango: NOPAT con 21 % y marcado; la tasa real se muestra', () => {
    const r = last(tables({ pretax: () => 100, tax: () => 60 }));
    expect(r.returns.taxFallback).toBe(true);
    expect(r.returns.nopat).toBeCloseTo(150 * 0.79, 9);
    expect(r.income.taxRate).toBeCloseTo(0.6, 12);
    expect(last(tables({ pretax: () => -5, tax: () => 1 })).income.taxRate).toBeNull();
  });

  it('gestión del capital: deuda neta, deuda neta / EBITDA, cobertura de intereses y pagos en acciones / ganancia', () => {
    const g = last(tables()).management;
    // 2025: deuda 300 − 10 × 12 = 180, caja 50
    expect(g.netDebt).toBe(130);
    expect(g.netDebtToEbitda).toBeCloseTo(130 / 170, 12);
    expect(g.interestCoverage).toBeCloseTo(150 / 8, 12);
    expect(g.sbcToNetIncome).toBeCloseTo(10 / 100, 12);
    // más caja que deuda: deuda neta negativa (no se esconde)
    expect(last(tables({ cash: () => 400 })).management.netDebtToEbitda).toBeCloseTo(-220 / 170, 12);
  });

  it('gestión: divisores ≤ 0 o datos que faltan dan null, nunca un número engañoso', () => {
    const neg = last(tables({ operatingIncome: () => -50, da: () => 20, netIncome: () => -10 })).management;
    expect(neg.netDebtToEbitda).toBeNull();
    expect(neg.interestCoverage).toBeCloseTo(-50 / 8, 12);
    expect(neg.sbcToNetIncome).toBeNull();
    const missing = last(tables({ cash: null, omit: ['InterestExpense', 'ShareBasedCompensation'] })).management;
    expect(missing).toEqual({ netDebt: null, netDebtToEbitda: null, interestCoverage: null, sbcToNetIncome: null });
    expect(last(tables({ extraFlows: { ...base.extraFlows, InterestExpense: () => 0 } })).management.interestCoverage).toBeNull();
    // intereses negativos (hay empresas que informan así los ingresos netos por intereses): sin cobertura
    expect(last(tables({ extraFlows: { ...base.extraFlows, InterestExpense: () => -8 } })).management.interestCoverage).toBeNull();
  });

  it('medianas de la asignación: la del total es la mediana de los totales, no la suma de las medianas', () => {
    const t = tables({ extraFlows: { ...base.extraFlows, PaymentsForRepurchaseOfCommonStock: (y) => (y >= 2022 ? 90 : 0), PaymentsOfDividends: (y) => (y <= 2019 ? 90 : 0) } });
    const m = t.medians.allocation;
    expect(m.buybacks).toBe(0);
    expect(m.dividends).toBe(0);
    expect(m.expansionCapex).toBeCloseTo(30 / 90, 12);
    // totales: 2016-19 y 2022-25 = 139/90; 2020-21 = 49/90 ⇒ mediana 139/90 (la suma de medianas daría 49/90)
    expect(m.total).toBeCloseTo(139 / 90, 12);
    expect(tables({ omit: ['PaymentsToAcquireBusinessesNetOfCashAcquired'] }).medians.allocation.acquisitions).toBeNull();
    expect(t.medians.management.interestCoverage).toBeCloseTo(150 / 8, 12);
  });

  it('medianas de los ejercicios con dato', () => {
    const t = tables({ equity: (y) => (y % 2 ? 400 : 1000) });
    const roes = t.years.map((r) => r.returns.roe!).sort((a, b) => a - b);
    expect(t.medians.roe).toBeCloseTo((roes[4]! + roes[5]!) / 2, 12);
    expect(t.medians.roic).not.toBeNull();
    expect(tables({ operatingIncome: () => -50 }).medians.roic).toBeNull();
  });

  it('sin mirar el futuro: cifras basura presentadas después de hoy no cambian nada', () => {
    const clean = makeFacts(base);
    const dirty = makeFacts(base);
    const junk = (end: string, start?: string): Fact => ({ ...(start ? { start } : {}), end, val: 1e12, form: '10-K/A', filed: addDays(TODAY, 1) });
    for (const tag of Object.keys(dirty)) {
      const isInstant = dirty[tag]!.every((x) => x.start === undefined);
      for (const y of [2020, 2024, 2025, 2026]) dirty[tag]!.push(isInstant ? junk(`${y}-12-31`) : junk(`${y}-12-31`, `${y}-01-01`));
    }
    const t = (f: Record<string, Fact[]>) => financialTables(knownBefore(asFacts(f), TODAY), CFG, REPORT_CONFIG);
    expect(t(dirty)).toEqual(t(clean));
  });
});

describe('DCF año por año', () => {
  it('la tabla suma exactamente el valor', () => {
    const s = dcfSchedule(90, 0.05, 0.075, 0.025, 10);
    expect(s.rows).toHaveLength(10);
    expect(s.rows[0]).toMatchObject({ year: 1, fcf: 94.5 });
    expect(s.rows[0]!.discountFactor).toBeCloseTo(1 / 1.075, 12);
    expect(s.rows[9]!.fcf).toBeCloseTo(90 * 1.05 ** 10, 9);
    expect(s.terminalValue).toBeCloseTo((90 * 1.05 ** 10 * 1.025) / 0.05, 6);
    expect(s.terminalPresentValue).toBeCloseTo(s.terminalValue / 1.075 ** 10, 6);
    expect(s.equityValue).toBe(dcfValue(90, 0.05, 0.075, 0.025, 10));
    expect(s.equityValue).toBeCloseTo(s.rows.reduce((a, r) => a + r.presentValue, 0) + s.terminalPresentValue, 9);
  });
});

describe('tablas en el modo del curso (§3.4.4)', () => {
  const course = (spec: Partial<CompanySpec> = {}) => financialTables(knownBefore(asFacts(makeFacts({ ...base, ...spec })), TODAY), VALUATION_CONFIG, REPORT_CONFIG);

  it('el capital invertido resta los valores negociables (no la caja) y coincide con el del valor intrínseco', () => {
    const spec = { extraInstants: { ...base.extraInstants, MarketableSecuritiesCurrent: () => 30 } };
    const t = course(spec);
    expect(t.deducts).toBe('marketable_securities');
    expect(t.reinvestmentIncludesAcquisitions).toBe(true);
    const r = last(t).returns;
    // deuda 180 + arrendamientos 50 + patrimonio 500 − 30
    expect(r.deduction).toBe(30);
    expect(r.investedCapital).toBe(700);
    // la caja e inversiones (caja 50 + valores negociables 30) sigue siendo la de la deuda neta
    expect(r.cash).toBe(80);
    expect(last(t).management.netDebt).toBe(100);
    const iv = intrinsicValue({ known: knownBefore(asFacts(makeFacts({ ...base, ...spec })), TODAY), price: 150, marketCap: 1500, riskFree: 0.045, riskPremium: 0.03 }, VALUATION_CONFIG);
    if (!iv.ok) throw new Error('sin valor');
    for (const y of iv.value.years) {
      const row = t.years.find((x) => x.end === y.end)!;
      expect(row.returns.investedCapital).toBeCloseTo(y.investedCapital, 9);
      expect(row.returns.reinvestmentRate).toBeCloseTo(y.reinvestmentRate, 12);
    }
    // con adquisiciones 9 por año: reinversión = 50 − 20 + 4 + 9 = 43
    expect(last(t).returns.reinvestmentRate).toBeCloseTo(43 / (150 * 0.79), 12);
  });

  it('modo anterior: resta la caja', () => {
    const t = tables();
    expect(t.deducts).toBe('cash');
    expect(last(t).returns.deduction).toBe(50);
  });
});
