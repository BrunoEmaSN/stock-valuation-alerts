/**
 * Tablas de 10 ejercicios para el informe a pedido (spec §6.7): resultados, retorno sobre el capital invertido, flujo de
 * caja libre, adónde fue el flujo libre y gestión del capital. Puro. Usa las mismas cuentas que el valor intrínseco (§3.4), así que la tabla y
 * el valor nunca se contradicen. Un dato que la SEC no trae queda en `null` (se muestra "—"), nunca en 0.
 */
import type { ReportConfig, ValuationConfig } from '../config';
import { daysBetween } from '../dates';
import { CASH, DEBT, EQUITY, LEASES, TAGS, WORKING_CAPITAL, annualEnds, annualOn, instantOn, type FactsByTag } from './facts';
import { growthYear, investedCapitalOn, signedAnnual, taxRate } from './intrinsic';
import { median } from './stats';

type N = number | null;

export interface IncomeRow {
  revenue: N;
  revenueGrowth: N;
  ebitda: N;
  ebitdaMargin: N;
  /** amortizaciones */
  da: N;
  ebit: N;
  ebitMargin: N;
  interestExpense: N;
  pretax: N;
  tax: N;
  /** tasa efectiva (impuestos / resultado antes de impuestos); null si este es ≤ 0 */
  taxRate: N;
  netIncome: N;
  netMargin: N;
  dilutedShares: N;
  sharesGrowth: N;
  /** ganancia neta / acciones diluidas (calculado: la SEC lo da en una unidad que no se lee) */
  eps: N;
  epsGrowth: N;
}

export interface ReturnsRow {
  /** EBIT × (1 − tasa); con la tasa de respaldo si la efectiva sale de rango (`taxFallback`) */
  nopat: N;
  taxFallback: boolean;
  /** caja e inversiones (para la deuda neta) */
  cash: N;
  debt: N;
  leases: N;
  equity: N;
  /** lo que resta el capital invertido: caja o valores negociables, según `FinancialTables.deducts` */
  deduction: N;
  /** deuda + arrendamientos + patrimonio − `deduction` (la misma cuenta que el valor intrínseco) */
  investedCapital: N;
  /** ganancia neta / patrimonio */
  roe: N;
  /** igual que en el valor intrínseco: null si el ejercicio no es válido para estimar el crecimiento */
  roic: N;
  reinvestmentRate: N;
  /** reinversión / NOPAT × ROIC */
  growth: N;
}

export interface CashFlowRow {
  ocf: N;
  capex: N;
  /** = amortizaciones, con tope en el capex total (spec §3.4.3) */
  maintenanceCapex: N;
  expansionCapex: N;
  sbc: N;
  /** aumento del capital de trabajo (positivo = consume caja); null si falta cobrar o pagar */
  workingCapitalChange: N;
  /** flujo operativo − capex de mantenimiento − pagos en acciones */
  fcf: N;
  fcfMargin: N;
  fcfPerShare: N;
  fcfGrowth: N;
}

/** Adónde fue el flujo libre, en fracción del flujo libre (null si el flujo libre es ≤ 0 o falta el dato). */
export interface AllocationRow {
  expansionCapex: N;
  acquisitions: N;
  buybacks: N;
  /** deuda del año anterior − deuda de este año (variación del balance) */
  netDebtRepayment: N;
  dividends: N;
  /** suma de los que hay */
  total: N;
}

/**
 * Gestión del capital (spec §6.7): cifras sin juicio (no hay umbrales de "bueno" o "malo"). La dilución está en
 * `income.sharesGrowth`.
 */
export interface ManagementRow {
  /** deuda − caja e inversiones (negativa = más caja que deuda); sin arrendamientos */
  netDebt: N;
  /** deuda neta / EBITDA; null si el EBITDA es ≤ 0 */
  netDebtToEbitda: N;
  /** EBIT / intereses; null si no hay intereses informados o son ≤ 0 */
  interestCoverage: N;
  /** pagos en acciones / ganancia neta; null si la ganancia es ≤ 0 */
  sbcToNetIncome: N;
}

export interface YearRow {
  /** cierre del ejercicio */
  end: string;
  income: IncomeRow;
  returns: ReturnsRow;
  cashFlow: CashFlowRow;
  allocation: AllocationRow;
  management: ManagementRow;
}

export interface FinancialTables {
  /** qué resta el capital invertido (parámetro `intrinsic.investedCapitalDeducts`) */
  deducts: 'cash' | 'marketable_securities';
  /** si la tasa de reinversión incluye las adquisiciones (parámetro `intrinsic.reinvestmentIncludesAcquisitions`) */
  reinvestmentIncludesAcquisitions: boolean;
  /** ascendentes, como mucho `years` */
  years: YearRow[];
  /** medianas de los ejercicios mostrados que tienen el dato (la del total es la mediana de los totales, no la suma) */
  medians: { roe: N; roic: N; reinvestmentRate: N; growth: N; allocation: AllocationRow; management: ManagementRow };
}

const div = (a: N, b: N): N => (a === null || b === null || b === 0 ? null : a / b);
const divPos = (a: N, b: N): N => (b !== null && b > 0 ? div(a, b) : null);
const growthOf = (cur: N, prev: N): N => (cur === null || prev === null || prev <= 0 ? null : cur / prev - 1);
const add = (...xs: N[]): N => (xs.some((x) => x === null) ? null : xs.reduce<number>((s, x) => s + (x as number), 0));
const med = (xs: N[]): N => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? median(v) : null;
};

/** Valores de un ejercicio, sin las variaciones contra el anterior. */
function rawYear(known: FactsByTag, end: string, cfg: ValuationConfig) {
  const p = cfg.periods;
  const a = (tags: readonly string[]): N => annualOn(known, tags, end, p) ?? null;
  const revenue = a(TAGS.revenue);
  const ebit = a(TAGS.operatingIncome);
  const da = a(TAGS.da);
  const pretax = a(TAGS.pretax);
  const tax = a(TAGS.incomeTax);
  const netIncome = a(TAGS.netIncome);
  const dilutedShares = a(TAGS.dilutedShares);
  const ocf = a(TAGS.ocf);
  const capex = a(TAGS.capex);
  const sbc = a(TAGS.sbc);
  const cash = instantOn(known, CASH, end) ?? null;
  const debt = instantOn(known, DEBT, end) ?? null;
  const leases = instantOn(known, LEASES, end) ?? null;
  const equity = instantOn(known, EQUITY, end) ?? null;

  const ar = signedAnnual(known, WORKING_CAPITAL.receivables, end, p);
  const ap = signedAnnual(known, WORKING_CAPITAL.payables, end, p);
  const inv = signedAnnual(known, WORKING_CAPITAL.inventories, end, p) ?? 0;
  const workingCapitalChange = ar === undefined || ap === undefined ? null : ar + inv + ap;

  const maintenanceCapex = capex === null ? null : da === null ? capex : Math.min(Math.max(da, 0), capex);
  const expansionCapex = capex === null || maintenanceCapex === null ? null : capex - maintenanceCapex;
  const fcf = ocf === null || maintenanceCapex === null ? null : ocf - maintenanceCapex - (sbc ?? 0);
  const t = taxRate(known, end, cfg);
  const g = growthYear(known, end, cfg).year;
  const ic = investedCapitalOn(known, end, cfg);
  const eps = divPos(netIncome, dilutedShares);

  return {
    income: {
      revenue,
      ebitda: add(ebit, da),
      da,
      ebit,
      interestExpense: a(TAGS.interestExpense),
      pretax,
      tax,
      taxRate: pretax !== null && pretax > 0 ? div(tax, pretax) : null,
      netIncome,
      dilutedShares,
      eps,
    },
    returns: {
      nopat: ebit === null ? null : ebit * (1 - t.rate),
      taxFallback: t.fallback,
      cash,
      debt,
      leases,
      equity,
      deduction: ic?.deduction ?? null,
      investedCapital: ic?.value ?? null,
      roe: divPos(netIncome, equity),
      roic: g?.roic ?? null,
      reinvestmentRate: g?.reinvestmentRate ?? null,
      growth: g?.growth ?? null,
    },
    cashFlow: { ocf, capex, maintenanceCapex, expansionCapex, sbc, workingCapitalChange, fcf, fcfPerShare: divPos(fcf, dilutedShares) },
    flows: { acquisitions: a(TAGS.acquisitions), buybacks: a(TAGS.buybacks), dividends: a(TAGS.dividends) },
  };
}

/**
 * Tablas de los últimos `report.years` ejercicios presentados. `known` = cifras presentadas antes de la fecha del
 * informe (sin mirar el futuro). Para las variaciones del primer ejercicio se usa uno más, que no se muestra.
 */
export function financialTables(known: FactsByTag, cfg: ValuationConfig, report: ReportConfig): FinancialTables {
  const p = cfg.periods;
  const ends = annualEnds(known, [...TAGS.revenue, ...TAGS.operatingIncome], report.years + 1, p);
  const raws = ends.map((end) => ({ end, ...rawYear(known, end, cfg) }));
  const rows: YearRow[] = [];
  raws.forEach((r, i) => {
    const prevRaw = i > 0 ? raws[i - 1] : undefined;
    // solo se compara contra el ejercicio inmediatamente anterior (sin huecos)
    const gap = prevRaw ? daysBetween(prevRaw.end, r.end) : 0;
    const prev = prevRaw && gap >= p.annualMinDays && gap <= p.annualMaxDays ? prevRaw : undefined;
    if (i === 0 && raws.length > report.years) return;
    const inc = r.income;
    const rev = inc.revenue;
    const fcf = r.cashFlow.fcf;
    const share = (x: N): N => (fcf !== null && fcf > 0 ? div(x, fcf) : null);
    const netDebtRepayment = prev && prev.returns.debt !== null && r.returns.debt !== null ? prev.returns.debt - r.returns.debt : null;
    const netDebt = r.returns.debt === null || r.returns.cash === null ? null : r.returns.debt - r.returns.cash;
    const parts = [r.cashFlow.expansionCapex, r.flows.acquisitions, r.flows.buybacks, netDebtRepayment, r.flows.dividends].map(share);
    rows.push({
      end: r.end,
      income: {
        ...inc,
        revenueGrowth: growthOf(rev, prev?.income.revenue ?? null),
        ebitdaMargin: divPos(inc.ebitda, rev),
        ebitMargin: divPos(inc.ebit, rev),
        netMargin: divPos(inc.netIncome, rev),
        sharesGrowth: growthOf(inc.dilutedShares, prev?.income.dilutedShares ?? null),
        epsGrowth: growthOf(inc.eps, prev?.income.eps ?? null),
      },
      returns: r.returns,
      cashFlow: { ...r.cashFlow, fcfMargin: divPos(fcf, rev), fcfGrowth: growthOf(fcf, prev?.cashFlow.fcf ?? null) },
      allocation: {
        expansionCapex: parts[0] ?? null,
        acquisitions: parts[1] ?? null,
        buybacks: parts[2] ?? null,
        netDebtRepayment: parts[3] ?? null,
        dividends: parts[4] ?? null,
        total: parts.every((x) => x === null) ? null : parts.reduce<number>((s, x) => s + (x ?? 0), 0),
      },
      management: {
        netDebt,
        netDebtToEbitda: divPos(netDebt, inc.ebitda),
        interestCoverage: divPos(inc.ebit, inc.interestExpense),
        sbcToNetIncome: divPos(r.cashFlow.sbc, inc.netIncome),
      },
    });
  });
  return {
    deducts: cfg.intrinsic.investedCapitalDeducts,
    reinvestmentIncludesAcquisitions: cfg.intrinsic.reinvestmentIncludesAcquisitions,
    years: rows,
    medians: {
      roe: med(rows.map((r) => r.returns.roe)),
      roic: med(rows.map((r) => r.returns.roic)),
      reinvestmentRate: med(rows.map((r) => r.returns.reinvestmentRate)),
      growth: med(rows.map((r) => r.returns.growth)),
      allocation: {
        expansionCapex: med(rows.map((r) => r.allocation.expansionCapex)),
        acquisitions: med(rows.map((r) => r.allocation.acquisitions)),
        buybacks: med(rows.map((r) => r.allocation.buybacks)),
        netDebtRepayment: med(rows.map((r) => r.allocation.netDebtRepayment)),
        dividends: med(rows.map((r) => r.allocation.dividends)),
        total: med(rows.map((r) => r.allocation.total)),
      },
      management: {
        netDebt: med(rows.map((r) => r.management.netDebt)),
        netDebtToEbitda: med(rows.map((r) => r.management.netDebtToEbitda)),
        interestCoverage: med(rows.map((r) => r.management.interestCoverage)),
        sbcToNetIncome: med(rows.map((r) => r.management.sbcToNetIncome)),
      },
    },
  };
}
