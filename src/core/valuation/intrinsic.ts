/**
 * Valor intrínseco y margen de seguridad (spec §3.4): flujo de caja descontado en dos etapas. Solo contexto: no decide
 * la categoría. Puro. Recibe las cifras ya filtradas por fecha de presentación (`knownBefore`), así que no mira el futuro.
 */
import type { IntrinsicConfig, ValuationConfig } from '../config';
import { CASH, DEBT, EQUITY, LEASES, MARKETABLE_SECURITIES, TAGS, WORKING_CAPITAL, annualEnds, annualOn, instantOn, ttm, type FactsByTag, type SignedTag } from './facts';
import { median } from './stats';

/** Por qué no hay valor intrínseco (spec §3.4.9). */
export type IntrinsicNoValue =
  | { kind: 'missing_cash_flow' }
  | { kind: 'non_positive_fcf'; fcf: number }
  | { kind: 'few_growth_years'; valid: number; min: number }
  | { kind: 'no_rate' }
  | { kind: 'rate_below_terminal'; rate: number; terminal: number };

/** Indicios del cálculo: se muestran, no lo cambian. */
export type IntrinsicFlag =
  | { kind: 'no_sbc' }
  | { kind: 'no_da' }
  | { kind: 'no_working_capital'; years: number }
  | { kind: 'tax_fallback'; years: number }
  | { kind: 'no_acquisitions'; years: number }
  | { kind: 'growth_clamped'; raw: number; to: number };

/** Un ejercicio de la estimación del crecimiento. */
export interface GrowthYear {
  /** cierre del ejercicio */
  end: string;
  nopat: number;
  /** capex − amortizaciones + variación del capital de trabajo (+ adquisiciones, si `reinvestmentIncludesAcquisitions`) */
  reinvestment: number;
  investedCapital: number;
  /** reinversión / NOPAT */
  reinvestmentRate: number;
  /** NOPAT / capital invertido */
  roic: number;
  /** reinversión / NOPAT × ROIC */
  growth: number;
}

export interface IntrinsicValue {
  /** flujo de caja libre inicial (12 meses): operativo − capex de mantenimiento − pagos en acciones */
  fcf0: number;
  maintenanceCapex: number;
  /** capex total − mantenimiento */
  expansionCapex: number;
  /** ejercicios válidos usados para g₁ (ascendentes) */
  years: GrowthYear[];
  /** mediana de los crecimientos de los ejercicios, antes de acotar */
  growthRaw: number;
  /** g₁ acotado a [piso, tope] */
  growth: number;
  /** medianas para mostrar (el crecimiento usa la mediana de los productos, no el producto de las medianas) */
  medianReinvestmentRate: number;
  medianRoic: number;
  /** r = bono + prima */
  discountRate: number;
  terminalGrowth: number;
  /** valor del patrimonio (misma unidad que la capitalización) */
  equityValue: number;
  /** valor por unidad cotizada */
  perUnit: number;
  /** (valor − precio) / valor */
  margin: number;
  /** con g₁ − sensitivityDelta (piso: growthFloor) */
  sensitivity: { growth: number; perUnit: number; margin: number };
  flags: IntrinsicFlag[];
}

export type IntrinsicResult = { ok: true; value: IntrinsicValue } | { ok: false; reason: IntrinsicNoValue; flags: IntrinsicFlag[] };

export interface IntrinsicInput {
  /** cifras presentadas antes del día del precio */
  known: FactsByTag;
  price: number;
  marketCap: number;
  /** bono de EE.UU. a 10 años (fracción) o null */
  riskFree: number | null;
  riskPremium: number;
}

/**
 * Valor del patrimonio: Σ (t = 1..N) F·(1+g)ᵗ/(1+r)ᵗ + [F·(1+g)ᴺ·(1+g_T)/(r − g_T)] / (1+r)ᴺ.
 * Exige r > g_T (si no, la perpetuidad no converge).
 */
export function dcfValue(fcf0: number, growth: number, rate: number, terminal: number, years: number): number {
  return dcfSchedule(fcf0, growth, rate, terminal, years).equityValue;
}

/** Un año proyectado del DCF. */
export interface DcfRow {
  year: number;
  fcf: number;
  /** 1 / (1+r)ᵗ */
  discountFactor: number;
  presentValue: number;
}

export interface DcfSchedule {
  rows: DcfRow[];
  /** valor terminal en el año N: F_N·(1+g_T)/(r − g_T) */
  terminalValue: number;
  terminalPresentValue: number;
  equityValue: number;
}

/** El DCF año por año (para el informe); `dcfValue` es su total, así que la tabla y el valor nunca difieren. */
export function dcfSchedule(fcf0: number, growth: number, rate: number, terminal: number, years: number): DcfSchedule {
  if (!(rate > terminal)) throw new Error(`DCF: la tasa (${rate}) tiene que ser mayor que el crecimiento perpetuo (${terminal})`);
  const rows: DcfRow[] = [];
  let f = fcf0;
  for (let t = 1; t <= years; t++) {
    f *= 1 + growth;
    const discountFactor = 1 / (1 + rate) ** t;
    rows.push({ year: t, fcf: f, discountFactor, presentValue: f * discountFactor });
  }
  const terminalValue = (f * (1 + terminal)) / (rate - terminal);
  const terminalPresentValue = terminalValue / (1 + rate) ** years;
  return { rows, terminalValue, terminalPresentValue, equityValue: rows.reduce((a, r) => a + r.presentValue, 0) + terminalPresentValue };
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Primer concepto (con su signo) que tenga el valor anual a ese cierre. */
export function signedAnnual(known: FactsByTag, tags: readonly SignedTag[], end: string, p: ValuationConfig['periods']): number | undefined {
  for (const t of tags) {
    const v = annualOn(known, [t.tag], end, p);
    if (v !== undefined) return t.sign * v;
  }
  return undefined;
}

/** Tasa efectiva de un ejercicio, o la de respaldo si no hay datos o sale del rango aceptable (spec §3.4.12). */
export function taxRate(known: FactsByTag, end: string, cfg: ValuationConfig): { rate: number; fallback: boolean } {
  const p = cfg.periods;
  const pretax = annualOn(known, TAGS.pretax, end, p);
  const tax = annualOn(known, TAGS.incomeTax, end, p);
  if (pretax !== undefined && tax !== undefined && pretax > 0) {
    const rate = tax / pretax;
    if (rate >= cfg.flags.taxRateMin && rate <= cfg.flags.taxRateMax) return { rate, fallback: false };
  }
  return { rate: cfg.intrinsic.fallbackTaxRate, fallback: true };
}

/**
 * Crecimiento de un ejercicio por fundamentales: (reinversión / NOPAT) × ROIC. Fuera si falta un dato o si el NOPAT o
 * el capital invertido son ≤ 0 (la rentabilidad no tiene sentido).
 */
/**
 * Capital invertido al cierre `end`: deuda + arrendamientos + patrimonio − (caja e inversiones, o solo los valores
 * negociables corrientes, según `investedCapitalDeducts`). `deduction` = lo que se restó. Sin deuda o patrimonio (o sin
 * caja, en el modo 'cash'), no hay.
 */
export function investedCapitalOn(known: FactsByTag, end: string, cfg: ValuationConfig): { value: number; deduction: number } | undefined {
  const debt = instantOn(known, DEBT, end);
  const equity = instantOn(known, EQUITY, end);
  const deduction = cfg.intrinsic.investedCapitalDeducts === 'cash' ? instantOn(known, CASH, end) : (instantOn(known, MARKETABLE_SECURITIES, end) ?? 0);
  if (debt === undefined || equity === undefined || deduction === undefined) return undefined;
  return { value: debt + (instantOn(known, LEASES, end) ?? 0) + equity - deduction, deduction };
}

export function growthYear(
  known: FactsByTag,
  end: string,
  cfg: ValuationConfig,
): { year?: GrowthYear; noWc: boolean; taxFallback: boolean; noAcquisitions: boolean } {
  const p = cfg.periods;
  const oi = annualOn(known, TAGS.operatingIncome, end, p);
  const capex = annualOn(known, TAGS.capex, end, p);
  const da = annualOn(known, TAGS.da, end, p);
  const ic = investedCapitalOn(known, end, cfg);
  const tax = taxRate(known, end, cfg);
  if (oi === undefined || capex === undefined || da === undefined || ic === undefined) {
    return { noWc: false, taxFallback: false, noAcquisitions: false };
  }
  const ar = signedAnnual(known, WORKING_CAPITAL.receivables, end, p);
  const ap = signedAnnual(known, WORKING_CAPITAL.payables, end, p);
  const inv = signedAnnual(known, WORKING_CAPITAL.inventories, end, p) ?? 0;
  const noWc = ar === undefined || ap === undefined;
  const dWc = noWc ? 0 : (ar as number) + inv + (ap as number);
  const nopat = oi * (1 - tax.rate);
  const investedCapital = ic.value;
  // sin el dato no se sabe si no compró nada o si lo informa con un concepto propio: va como 0 y se avisa
  const acquisitions = cfg.intrinsic.reinvestmentIncludesAcquisitions ? annualOn(known, TAGS.acquisitions, end, p) : 0;
  const noAcquisitions = acquisitions === undefined;
  if (nopat <= 0 || investedCapital <= 0) return { noWc, taxFallback: tax.fallback, noAcquisitions };
  const reinvestment = capex - da + dWc + (acquisitions ?? 0);
  const reinvestmentRate = reinvestment / nopat;
  const roic = nopat / investedCapital;
  return { year: { end, nopat, reinvestment, investedCapital, reinvestmentRate, roic, growth: reinvestmentRate * roic }, noWc, taxFallback: tax.fallback, noAcquisitions };
}

/** Flujo de caja libre de los últimos 12 meses con el capex de mantenimiento (spec §3.4.3). */
function initialFcf(known: FactsByTag, cfg: ValuationConfig, flags: IntrinsicFlag[]): { fcf0: number; maintenanceCapex: number; expansionCapex: number } | undefined {
  const p = cfg.periods;
  const ocf = ttm(known, TAGS.ocf, p);
  const capex = ttm(known, TAGS.capex, p);
  if (!ocf || !capex || ocf.end !== capex.end) return undefined;
  const da = ttm(known, TAGS.da, p);
  let maintenanceCapex = capex.value;
  if (da && da.end === capex.end) maintenanceCapex = Math.min(Math.max(da.value, 0), capex.value);
  else flags.push({ kind: 'no_da' });
  const sbc = ttm(known, TAGS.sbc, p);
  let sbcValue = 0;
  if (sbc && sbc.end === ocf.end) sbcValue = sbc.value;
  else flags.push({ kind: 'no_sbc' });
  return { fcf0: ocf.value - maintenanceCapex - sbcValue, maintenanceCapex, expansionCapex: capex.value - maintenanceCapex };
}

export function intrinsicValue(input: IntrinsicInput, cfg: ValuationConfig): IntrinsicResult {
  const ic: IntrinsicConfig = cfg.intrinsic;
  const flags: IntrinsicFlag[] = [];
  const fail = (reason: IntrinsicNoValue): IntrinsicResult => ({ ok: false, reason, flags });

  const base = initialFcf(input.known, cfg, flags);
  if (!base) return fail({ kind: 'missing_cash_flow' });
  if (base.fcf0 <= 0) return fail({ kind: 'non_positive_fcf', fcf: base.fcf0 });

  const years: GrowthYear[] = [];
  let noWc = 0;
  let taxFallback = 0;
  let noAcquisitions = 0;
  for (const end of annualEnds(input.known, TAGS.operatingIncome, ic.growthYears, cfg.periods)) {
    const g = growthYear(input.known, end, cfg);
    if (!g.year) continue;
    years.push(g.year);
    if (g.noWc) noWc++;
    if (g.taxFallback) taxFallback++;
    if (g.noAcquisitions) noAcquisitions++;
  }
  if (noWc) flags.push({ kind: 'no_working_capital', years: noWc });
  if (taxFallback) flags.push({ kind: 'tax_fallback', years: taxFallback });
  if (noAcquisitions) flags.push({ kind: 'no_acquisitions', years: noAcquisitions });
  if (years.length < ic.minGrowthYears) return fail({ kind: 'few_growth_years', valid: years.length, min: ic.minGrowthYears });

  const growthRaw = median(years.map((y) => y.growth));
  const growth = clamp(growthRaw, ic.growthFloor, ic.growthCap);
  if (growth !== growthRaw) flags.push({ kind: 'growth_clamped', raw: growthRaw, to: growth });

  if (input.riskFree === null) return fail({ kind: 'no_rate' });
  const discountRate = input.riskFree + input.riskPremium;
  if (!(discountRate > ic.terminalGrowth)) return fail({ kind: 'rate_below_terminal', rate: discountRate, terminal: ic.terminalGrowth });

  const units = input.marketCap / input.price;
  const at = (g: number) => {
    const equityValue = dcfValue(base.fcf0, g, discountRate, ic.terminalGrowth, ic.projectionYears);
    return { equityValue, perUnit: equityValue / units, margin: 1 - input.marketCap / equityValue };
  };
  const main = at(growth);
  const sensGrowth = Math.max(growth - ic.sensitivityDelta, ic.growthFloor);
  const sens = at(sensGrowth);

  return {
    ok: true,
    value: {
      ...base,
      years,
      growthRaw,
      growth,
      medianReinvestmentRate: median(years.map((y) => y.reinvestmentRate)),
      medianRoic: median(years.map((y) => y.roic)),
      discountRate,
      terminalGrowth: ic.terminalGrowth,
      ...main,
      sensitivity: { growth: sensGrowth, perUnit: sens.perUnit, margin: sens.margin },
      flags,
    },
  };
}
