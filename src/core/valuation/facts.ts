/**
 * Cifras de los balances presentados ante la SEC (XBRL), ya normalizadas por el adaptador: un mapa `concepto -> hechos`
 * con las taxonomías us-gaap, ifrs-full y dei juntas, solo en dólares (USD, USD/acción) o acciones.
 *
 * Todo se calcula "a una fecha": primero `knownBefore` deja solo lo presentado ANTES de esa fecha (según `filed`, no según
 * el cierre del período) y recién después se eligen valores. Así una reexpresión presentada más tarde nunca se usa para
 * un mes anterior (sin mirar el futuro).
 */
import type { ValuationConfig } from '../config';
import { addDays, daysBetween } from '../dates';

export interface Fact {
  /** inicio del período (AAAA-MM-DD); ausente en valores de balance (instantáneos) */
  start?: string;
  /** fin del período o fecha del valor instantáneo (AAAA-MM-DD) */
  end: string;
  val: number;
  /** formulario: 10-K, 10-Q, 20-F, 40-F… (con o sin /A) */
  form: string;
  /** fecha de presentación (AAAA-MM-DD) */
  filed: string;
}

export type FactsByTag = Readonly<Record<string, readonly Fact[]>>;

type PeriodCfg = ValuationConfig['periods'];

/**
 * Solo los hechos presentados estrictamente antes de `date`. Estrictamente: un informe presentado el mismo día (quizás
 * después del cierre) no se usa con el precio de cierre de ese día. Cuesta, como mucho, un día de atraso.
 */
export function knownBefore(facts: FactsByTag, date: string): FactsByTag {
  const out: Record<string, readonly Fact[]> = {};
  for (const [tag, xs] of Object.entries(facts)) {
    const kept = xs.filter((f) => f.filed < date);
    if (kept.length) out[tag] = kept;
  }
  return out;
}

export const durationDays = (f: Fact): number => (f.start ? daysBetween(f.start, f.end) : 0);
const isAnnual = (f: Fact, p: PeriodCfg): boolean => f.start !== undefined && durationDays(f) >= p.annualMinDays && durationDays(f) <= p.annualMaxDays;
const near = (a: string, b: string, days: number): boolean => Math.abs(daysBetween(a, b)) <= days;
const isForeignAnnual = (form: string): boolean => /^(20-F|40-F)/.test(form);

/** El mismo período aparece en varios informes (el original y los comparativos siguientes): gana el presentado último. */
function dedupe(facts: readonly Fact[]): Fact[] {
  const by = new Map<string, Fact>();
  for (const f of facts) {
    const k = `${f.start ?? ''}|${f.end}`;
    const prev = by.get(k);
    if (!prev || f.filed > prev.filed) by.set(k, f);
  }
  return [...by.values()].sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : durationDays(a) - durationDays(b)));
}

export interface FlowValue {
  value: number;
  /** cierre del último período incluido */
  end: string;
  /**
   * 'ttm' = últimos 12 meses que se actualizan cada trimestre. 'annual' = emisor que solo publica el anual en XBRL
   * (20-F/40-F): puede tener hasta ~15 meses de atraso.
   */
  basis: 'ttm' | 'annual';
  tag: string;
}

/**
 * Últimos 12 meses de un concepto de flujo (ganancia, flujo de caja…). Los trimestrales de EE.UU. traen el ACUMULADO del
 * año: TTM = último anual + acumulado actual − acumulado del mismo período del año anterior. Sin trimestrales posteriores
 * al último anual, devuelve el anual. Entre conceptos alternativos gana el de dato más reciente (a igual fecha, el primero).
 */
export function ttm(facts: FactsByTag, tags: readonly string[], p: PeriodCfg): FlowValue | undefined {
  let best: FlowValue | undefined;
  for (const tag of tags) {
    const all = dedupe(facts[tag] ?? []);
    const annual = all.filter((f) => isAnnual(f, p));
    const a = annual[annual.length - 1];
    if (!a) continue;
    let cand: FlowValue = { value: a.val, end: a.end, basis: isForeignAnnual(a.form) ? 'annual' : 'ttm', tag };
    // acumulado del ejercicio siguiente: empieza al día siguiente del cierre anual y dura menos de un año
    const ytd = all
      .filter((f) => f.start !== undefined && f.end > a.end && durationDays(f) >= p.ytdMinDays && durationDays(f) <= p.ytdMaxDays && near(f.start, addDays(a.end, 1), p.matchToleranceDays))
      .sort((x, y) => (x.end < y.end ? 1 : x.end > y.end ? -1 : durationDays(y) - durationDays(x)))[0];
    if (ytd) {
      const prevEnd = addDays(ytd.end, -365);
      const prev = all.find(
        (f) => f.start !== undefined && near(f.end, prevEnd, p.matchToleranceDays) && Math.abs(durationDays(f) - durationDays(ytd)) <= p.matchToleranceDays,
      );
      if (prev) cand = { value: a.val + ytd.val - prev.val, end: ytd.end, basis: 'ttm', tag };
    }
    if (!best || cand.end > best.end) best = cand;
  }
  return best;
}

/** Los dos últimos valores anuales de un concepto (para comparar un ejercicio contra el anterior). */
export function lastTwoAnnual(facts: FactsByTag, tags: readonly string[], p: PeriodCfg): { last: Fact; prev: Fact } | undefined {
  for (const tag of tags) {
    const annual = dedupe(facts[tag] ?? []).filter((f) => isAnnual(f, p));
    const last = annual[annual.length - 1];
    if (!last) continue;
    const prev = annual.filter((f) => near(f.end, addDays(last.end, -365), p.matchToleranceDays)).pop();
    return prev ? { last, prev } : undefined;
  }
  return undefined;
}

/** Una forma de calcular un valor de balance: suma de conceptos obligatorios y opcionales a una misma fecha. */
export interface Recipe {
  required: readonly string[];
  optional?: readonly string[];
}

const instantAt = (facts: FactsByTag, tag: string, end: string): number | undefined =>
  dedupe(facts[tag] ?? []).find((f) => f.start === undefined && f.end === end)?.val;

/**
 * Valor de balance (deuda, caja, patrimonio…): para cada receta, la fecha más reciente en que están TODOS sus conceptos
 * obligatorios. Gana el dato más reciente; a igual fecha, la primera receta.
 */
export function instant(facts: FactsByTag, recipes: readonly Recipe[]): { value: number; end: string } | undefined {
  let best: { value: number; end: string } | undefined;
  for (const r of recipes) {
    const first = r.required[0];
    if (!first) continue;
    const dates = dedupe(facts[first] ?? [])
      .filter((f) => f.start === undefined)
      .map((f) => f.end)
      .reverse();
    for (const end of dates) {
      const req = r.required.map((t) => instantAt(facts, t, end));
      if (req.some((v) => v === undefined)) continue;
      const opt = (r.optional ?? []).map((t) => instantAt(facts, t, end) ?? 0);
      const value = [...(req as number[]), ...opt].reduce((s, v) => s + v, 0);
      if (!best || end > best.end) best = { value, end };
      break;
    }
  }
  return best;
}

/**
 * Valor de balance en una fecha exacta (p. ej. el cierre de un ejercicio), con la primera receta que tenga todos sus
 * conceptos obligatorios a esa fecha.
 */
export function instantOn(facts: FactsByTag, recipes: readonly Recipe[], end: string): number | undefined {
  for (const r of recipes) {
    const req = r.required.map((t) => instantAt(facts, t, end));
    if (req.length === 0 || req.some((v) => v === undefined)) continue;
    const opt = (r.optional ?? []).map((t) => instantAt(facts, t, end) ?? 0);
    return [...(req as number[]), ...opt].reduce((s, v) => s + v, 0);
  }
  return undefined;
}

/** Valor anual (ejercicio completo) de un concepto de flujo que cierra en `end`; entre alternativos, el primero que lo tenga. */
export function annualOn(facts: FactsByTag, tags: readonly string[], end: string, p: PeriodCfg): number | undefined {
  for (const tag of tags) {
    const f = dedupe(facts[tag] ?? []).find((x) => x.end === end && isAnnual(x, p));
    if (f) return f.val;
  }
  return undefined;
}

/** Cierres de los últimos `n` ejercicios anuales presentados de un concepto (ascendentes). */
export function annualEnds(facts: FactsByTag, tags: readonly string[], n: number, p: PeriodCfg): string[] {
  const ends = new Set<string>();
  for (const tag of tags) for (const f of dedupe(facts[tag] ?? [])) if (isAnnual(f, p)) ends.add(f.end);
  return n > 0 ? [...ends].sort().slice(-n) : [];
}

/** Último valor de un concepto instantáneo (p. ej. acciones en circulación) y el de ~1 año antes, si lo hay. */
export function latestInstant(facts: FactsByTag, tag: string, p: PeriodCfg): { value: number; end: string; yearBefore?: number } | undefined {
  const xs = dedupe(facts[tag] ?? []).filter((f) => f.start === undefined);
  const last = xs[xs.length - 1];
  if (!last) return undefined;
  const target = addDays(last.end, -365);
  const hi = addDays(target, p.yearBeforeAfterDays);
  const lo = addDays(target, -p.yearBeforeBeforeDays);
  const prev = xs.filter((f) => f.end <= hi && f.end >= lo).pop();
  return { value: last.val, end: last.end, ...(prev ? { yearBefore: prev.val } : {}) };
}

/** Conceptos equivalentes en us-gaap, IFRS y dei. El orden importa (a igual fecha gana el primero). */
export const TAGS = {
  netIncome: ['NetIncomeLoss', 'ProfitLossAttributableToOwnersOfParent'],
  operatingIncome: ['OperatingIncomeLoss', 'ProfitLossFromOperatingActivities'],
  pretax: [
    'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
    'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
    'ProfitLossBeforeTax',
  ],
  incomeTax: ['IncomeTaxExpenseBenefit', 'IncomeTaxExpenseContinuingOperations'],
  da: [
    'DepreciationDepletionAndAmortization',
    'DepreciationAmortizationAndAccretionNet',
    'DepreciationAndAmortization',
    'AdjustmentsForDepreciationAndAmortisationExpense',
    'AdjustmentsForDepreciationExpense',
    // Microsoft informa solo esta (spec §3.4.11)
    'Depreciation',
  ],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'CashFlowsFromUsedInOperatingActivities'],
  capex: [
    'PaymentsToAcquirePropertyPlantAndEquipment',
    'PaymentsToAcquireProductiveAssets',
    'PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets',
    'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
  ],
  /** pagos en acciones (el flujo operativo los suma de vuelta) */
  sbc: ['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense', 'AdjustmentsForSharebasedPayments'],
  sharesOutstanding: 'EntityCommonStockSharesOutstanding',
  // --- solo para las tablas del informe (spec §6.7) ---
  revenue: [
    'RevenueFromContractWithCustomerExcludingAssessedTax',
    'Revenues',
    'SalesRevenueNet',
    'RevenueFromContractWithCustomerIncludingAssessedTax',
    'Revenue',
  ],
  interestExpense: ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt', 'FinanceCosts'],
  dilutedShares: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'AdjustedWeightedAverageShares'],
  buybacks: ['PaymentsForRepurchaseOfCommonStock', 'PaymentsToAcquireOrRedeemEntitysShares'],
  dividends: ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock', 'DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid'],
  acquisitions: [
    'PaymentsToAcquireBusinessesNetOfCashAcquired',
    'PaymentsToAcquireBusinessesGross',
    'CashFlowsUsedInObtainingControlOfSubsidiariesOrOtherBusinessesClassifiedAsInvestingActivities',
  ],
} as const;

/**
 * Variación del capital de trabajo del estado de flujo de caja, con el signo que la lleva a "aumento del capital de
 * trabajo" (positivo = consume caja). us-gaap informa "aumento (disminución)"; IFRS, en cobrar e inventarios,
 * "disminución (aumento)": por eso el signo. Cuentas a cobrar y a pagar son obligatorias; inventarios, no (hay empresas
 * sin inventario).
 */
export interface SignedTag {
  tag: string;
  sign: 1 | -1;
}
export const WORKING_CAPITAL: { receivables: readonly SignedTag[]; inventories: readonly SignedTag[]; payables: readonly SignedTag[] } = {
  receivables: [
    { tag: 'IncreaseDecreaseInAccountsReceivable', sign: 1 },
    { tag: 'AdjustmentsForDecreaseIncreaseInTradeAndOtherReceivables', sign: -1 },
  ],
  inventories: [
    { tag: 'IncreaseDecreaseInInventories', sign: 1 },
    { tag: 'AdjustmentsForDecreaseIncreaseInInventories', sign: -1 },
  ],
  payables: [
    { tag: 'IncreaseDecreaseInAccountsPayable', sign: -1 },
    { tag: 'AdjustmentsForIncreaseDecreaseInTradeAndOtherPayables', sign: -1 },
  ],
};

export const DEBT: readonly Recipe[] = [
  { required: ['LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities'], optional: ['NotesAndLoansPayable'] },
  { required: ['LongTermDebt'], optional: ['ShortTermBorrowings', 'CommercialPaper'] },
  { required: ['LongTermDebtNoncurrent'], optional: ['LongTermDebtCurrent', 'ShortTermBorrowings', 'CommercialPaper'] },
  { required: ['Borrowings'] },
];

export const CASH: readonly Recipe[] = [
  { required: ['CashCashEquivalentsAndShortTermInvestments'] },
  { required: ['CashAndCashEquivalentsAtCarryingValue'], optional: ['ShortTermInvestments', 'MarketableSecuritiesCurrent'] },
  { required: ['CashAndCashEquivalents'] },
];

/**
 * Valores negociables corrientes (spec §3.4.4): lo que resta el capital invertido en el modo del curso. Si no se
 * informan, la empresa no tiene (se resta 0). Los no corrientes no se restan (el curso tampoco).
 */
export const MARKETABLE_SECURITIES: readonly Recipe[] = [
  { required: ['MarketableSecuritiesCurrent'] },
  { required: ['ShortTermInvestments'] },
  { required: ['AvailableForSaleSecuritiesDebtSecuritiesCurrent'] },
  { required: ['CurrentInvestments'] },
];

/** Arrendamientos operativos (spec §3.4.4): se suman al capital invertido; si no se informan, van sin ellos. */
export const LEASES: readonly Recipe[] = [
  { required: ['OperatingLeaseLiabilityNoncurrent'], optional: ['OperatingLeaseLiabilityCurrent'] },
  { required: ['OperatingLeaseLiability'] },
  { required: ['LeaseLiabilities'] },
];

export const EQUITY: readonly Recipe[] = [{ required: ['StockholdersEquity'] }, { required: ['EquityAttributableToOwnersOfParent'] }];
