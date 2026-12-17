/**
 * Datos de los balances presentados ante la SEC (XBRL), normalizados. El adaptador junta las taxonomías us-gaap, ifrs-full y
 * dei en un solo mapa `concepto -> hechos` (en dólares, dólares por acción o acciones). Acá solo hay lógica pura: elegir el
 * valor correcto entre muchos reportes repetidos, calcular los últimos 12 meses y armar la serie anual.
 */

export interface Fact {
  /** inicio del período (AAAA-MM-DD); ausente en valores de balance (instantáneos) */
  start?: string;
  end: string;
  val: number;
  /** formulario: 10-K, 10-Q, 20-F… */
  form: string;
  /** fecha de presentación (AAAA-MM-DD) */
  filed: string;
}

export type FactsByTag = Readonly<Record<string, readonly Fact[]>>;

const DAY = 86_400_000;
const ms = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const durationDays = (f: Fact): number => (f.start ? Math.round((ms(f.end) - ms(f.start)) / DAY) : 0);
const isAnnual = (f: Fact): boolean => f.start !== undefined && durationDays(f) >= 340 && durationDays(f) <= 380;
const near = (a: string, b: string, days: number): boolean => Math.abs(ms(a) - ms(b)) <= days * DAY;

/** El mismo período aparece en varios informes (el original y los comparativos de años siguientes): gana el presentado último. */
function dedupe(facts: readonly Fact[]): Fact[] {
  const by = new Map<string, Fact>();
  for (const f of facts) {
    const k = `${f.start ?? ''}|${f.end}`;
    const prev = by.get(k);
    if (!prev || f.filed > prev.filed) by.set(k, f);
  }
  return [...by.values()].sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
}

export interface FlowValue {
  value: number;
  /** cierre del último período incluido */
  end: string;
  /**
   * 'ttm' = cubre los últimos 12 meses y se actualiza cada trimestre (anual + acumulado actual − acumulado anterior, o el
   * informe anual 10-K recién presentado). 'annual' = emisor que solo publica el anual en XBRL (20-F/40-F): puede tener
   * hasta ~15 meses de atraso.
   */
  basis: 'ttm' | 'annual';
  tag: string;
}

/**
 * Últimos 12 meses de un concepto de flujo (ventas, ganancia, flujo de caja…). Los informes trimestrales de EE.UU. traen
 * el ACUMULADO del año: TTM = último anual + acumulado actual − acumulado del mismo período del año anterior.
 * Si no hay trimestrales posteriores al último anual devuelve el anual: con `basis: 'ttm'` si es un 10-K (son 12 meses
 * y el próximo trimestral lo actualiza) o `basis: 'annual'` si es un 20-F/40-F (emisor extranjero: los 6-K no traen XBRL). Entre varios conceptos alternativos usa el de dato más reciente.
 */
export function ttm(facts: FactsByTag, tags: readonly string[]): FlowValue | undefined {
  let best: FlowValue | undefined;
  for (const tag of tags) {
    const all = dedupe(facts[tag] ?? []);
    const annual = all.filter(isAnnual);
    const a = annual[annual.length - 1];
    if (!a) continue;
    let cand: FlowValue = { value: a.val, end: a.end, basis: /^(20-F|40-F)/.test(a.form) ? 'annual' : 'ttm', tag };
    // acumulado del ejercicio siguiente: empieza al día siguiente del cierre anual y dura menos de un año
    const ytd = all.filter((f) => f.start !== undefined && f.end > a.end && durationDays(f) >= 80 && durationDays(f) <= 300 && near(f.start, a.end, 15));
    const y = ytd.sort((p, q) => durationDays(q) - durationDays(p) || (q.end < p.end ? -1 : 1))[0];
    if (y) {
      const prevEnd = new Date(ms(y.end) - 365 * DAY).toISOString().slice(0, 10);
      const p = all.find((f) => f.start !== undefined && near(f.end, prevEnd, 15) && Math.abs(durationDays(f) - durationDays(y)) <= 15);
      if (p) cand = { value: a.val + y.val - p.val, end: y.end, basis: 'ttm', tag };
    }
    if (!best || cand.end > best.end) best = cand;
  }
  return best;
}

/** Valor anual de un concepto para el ejercicio que cierra en `end` (±15 días), o undefined. */
export function annualAt(facts: FactsByTag, tags: readonly string[], end: string): number | undefined {
  for (const tag of tags) {
    const f = dedupe(facts[tag] ?? []).find((x) => isAnnual(x) && near(x.end, end, 15));
    if (f) return f.val;
  }
  return undefined;
}

/** Cierres de ejercicio disponibles (fechas de fin de los valores anuales del concepto), ascendentes. */
export function fiscalYearEnds(facts: FactsByTag, tags: readonly string[]): string[] {
  const ends = new Set<string>();
  for (const tag of tags) for (const f of dedupe(facts[tag] ?? [])) if (isAnnual(f)) ends.add(f.end);
  return [...ends].sort();
}

/** Una forma de calcular un valor de balance: suma de conceptos obligatorios y opcionales a una misma fecha. */
export interface Recipe {
  required: readonly string[];
  optional?: readonly string[];
}

const instantAt = (facts: FactsByTag, tag: string, end: string): number | undefined =>
  dedupe(facts[tag] ?? []).find((f) => f.start === undefined && f.end === end)?.val;

/**
 * Valor de balance (deuda, caja, patrimonio…). Prueba las recetas en orden y, para cada una, la fecha más reciente
 * (o `at`, si se pide una fecha) en la que están TODOS los conceptos obligatorios. Gana el dato más reciente; a igual
 * fecha, la primera receta. Distintas empresas usan distintos conceptos para lo mismo: por eso hay recetas.
 */
export function instant(facts: FactsByTag, recipes: readonly Recipe[], at?: string): { value: number; end: string } | undefined {
  let best: { value: number; end: string } | undefined;
  for (const r of recipes) {
    const first = r.required[0];
    if (!first) continue;
    const dates = at ? [at] : dedupe(facts[first] ?? []).filter((f) => f.start === undefined).map((f) => f.end).reverse();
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

/** Último valor informado de un concepto instantáneo (p. ej. acciones en circulación de la carátula) y el de ~1 año antes. */
export function latestInstant(facts: FactsByTag, tag: string): { value: number; end: string; yearBefore?: number } | undefined {
  const xs = dedupe(facts[tag] ?? []).filter((f) => f.start === undefined);
  const last = xs[xs.length - 1];
  if (!last) return undefined;
  const target = ms(last.end) - 365 * DAY;
  const prev = xs.filter((f) => ms(f.end) <= target + 45 * DAY && ms(f.end) >= target - 120 * DAY).pop();
  return { value: last.val, end: last.end, ...(prev ? { yearBefore: prev.val } : {}) };
}

/** Conceptos equivalentes en us-gaap e IFRS. El orden importa: el primero que tenga datos más recientes gana. */
export const TAGS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'Revenue'],
  operatingIncome: ['OperatingIncomeLoss', 'ProfitLossFromOperatingActivities'],
  netIncome: ['NetIncomeLoss', 'ProfitLossAttributableToOwnersOfParent'],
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
  ],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'CashFlowsFromUsedInOperatingActivities'],
  capex: [
    'PaymentsToAcquirePropertyPlantAndEquipment',
    'PaymentsToAcquireProductiveAssets',
    'PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets',
    'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
  ],
  eps: ['EarningsPerShareDiluted', 'DilutedEarningsLossPerShare', 'EarningsPerShareBasic', 'BasicEarningsLossPerShare'],
  dilutedShares: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'AdjustedWeightedAverageShares', 'WeightedAverageShares'],
  sharesOutstanding: 'EntityCommonStockSharesOutstanding',
} as const;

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

export const EQUITY: readonly Recipe[] = [{ required: ['StockholdersEquity'] }, { required: ['EquityAttributableToOwnersOfParent'] }];
