/** Empresa sintética: informes trimestrales (10-Q acumulados) y anuales (10-K) como los de la SEC, y precios mensuales. */
import { addDays, monthEndsBefore } from '../src/core/dates';
import type { Fact, FactsByTag } from '../src/core/valuation/facts';
import type { Close, WatchEntry } from '../src/core/valuation/point';

type PerYear = (y: number) => number;

export interface CompanySpec {
  from: number;
  to: number;
  netIncome: PerYear;
  operatingIncome?: PerYear;
  da?: PerYear;
  ocf?: PerYear;
  capex?: PerYear;
  pretax?: PerYear;
  tax?: PerYear;
  /** acciones ordinarias de la carátula, por año en que se presenta el informe */
  shares?: PerYear;
  debt?: PerYear | null;
  cash?: PerYear | null;
  equity?: PerYear;
  /** otros conceptos de flujo (acumulados como los demás) y de balance, por nombre XBRL */
  extraFlows?: Record<string, PerYear>;
  extraInstants?: Record<string, PerYear>;
  /** quita conceptos de los de siempre (p. ej. para probar que falta uno) */
  omit?: readonly string[];
  /** 'quarterly' = 10-Q + 10-K; 'annual' = solo 20-F */
  reporting?: 'quarterly' | 'annual';
  /** días entre el cierre y la presentación */
  lagQ?: number;
  lagA?: number;
}

const QUARTER_ENDS = ['03-31', '06-30', '09-30'] as const;

export function makeFacts(s: CompanySpec): Record<string, Fact[]> {
  const lagQ = s.lagQ ?? 35;
  const lagA = s.lagA ?? 50;
  const annualOnly = s.reporting === 'annual';
  const annualForm = annualOnly ? '20-F' : '10-K';
  const out: Record<string, Fact[]> = {};
  const push = (tag: string, f: Fact) => (out[tag] ??= []).push(f);

  const flows: [string, PerYear | undefined][] = [
    ['NetIncomeLoss', s.netIncome],
    ['OperatingIncomeLoss', s.operatingIncome ?? ((y) => s.netIncome(y) * 1.5)],
    ['DepreciationDepletionAndAmortization', s.da ?? (() => 20)],
    ['NetCashProvidedByUsedInOperatingActivities', s.ocf ?? ((y) => s.netIncome(y) * 1.2)],
    ['PaymentsToAcquirePropertyPlantAndEquipment', s.capex ?? (() => 10)],
    ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', s.pretax ?? ((y) => s.netIncome(y) / 0.79)],
    ['IncomeTaxExpenseBenefit', s.tax ?? ((y) => s.netIncome(y) / 0.79 - s.netIncome(y))],
  ];
  flows.push(...Object.entries(s.extraFlows ?? {}));
  const instants: [string, PerYear | null | undefined][] = [
    ['LongTermDebt', s.debt === undefined ? () => 200 : s.debt],
    ['CashAndCashEquivalentsAtCarryingValue', s.cash === undefined ? () => 50 : s.cash],
    ['StockholdersEquity', s.equity ?? (() => 500)],
    ...Object.entries(s.extraInstants ?? {}),
  ];
  const shares = s.shares ?? (() => 10);

  for (let y = s.from; y <= s.to; y++) {
    const yearEnd = `${y}-12-31`;
    const filedA = addDays(yearEnd, lagA);
    for (const [tag, fn] of flows) {
      if (!fn) continue;
      const v = fn(y);
      // NaN = ese año no se informa el concepto
      if (Number.isNaN(v)) continue;
      push(tag, { start: `${y}-01-01`, end: yearEnd, val: v, form: annualForm, filed: filedA });
      // comparativo en el anual siguiente (mismo valor, presentado después)
      push(tag, { start: `${y}-01-01`, end: yearEnd, val: v, form: annualForm, filed: addDays(filedA, 365) });
      if (!annualOnly) {
        QUARTER_ENDS.forEach((qe, i) => {
          const end = `${y}-${qe}`;
          const filed = addDays(end, lagQ);
          const val = (v * (i + 1)) / 4;
          push(tag, { start: `${y}-01-01`, end, val, form: '10-Q', filed });
          push(tag, { start: `${y}-01-01`, end, val, form: '10-Q', filed: addDays(filed, 365) });
        });
      }
    }
    const reports: { end: string; filed: string; form: string }[] = [{ end: yearEnd, filed: filedA, form: annualForm }];
    if (!annualOnly) for (const qe of QUARTER_ENDS) reports.push({ end: `${y}-${qe}`, filed: addDays(`${y}-${qe}`, lagQ), form: '10-Q' });
    for (const r of reports) {
      for (const [tag, fn] of instants) if (fn) push(tag, { end: r.end, val: fn(y), form: r.form, filed: r.filed });
      push('EntityCommonStockSharesOutstanding', { end: addDays(r.filed, -5), val: shares(Number(r.filed.slice(0, 4))), form: r.form, filed: r.filed });
    }
  }
  for (const t of s.omit ?? []) delete out[t];
  return out;
}

/** Cierres en cada fin de mes de la ventana (y unos meses antes) más el cierre de `todayDate`. */
export function makeCloses(asOf: string, months: number, priceAt: (date: string, i: number) => number, todayDate: string, todayPrice: number): Close[] {
  const out = monthEndsBefore(asOf, months).map((date, i) => ({ date, close: priceAt(date, i) }));
  out.push({ date: todayDate, close: todayPrice });
  return out;
}

export const entry = (over: Partial<WatchEntry> = {}): WatchEntry => ({
  ticker: 'TEST',
  name: 'Empresa de prueba',
  cik: '0000000001',
  primary: 'pe',
  sharesPerUnit: 1,
  riskPremium: 0.03,
  ...over,
});

export const asFacts = (x: Record<string, Fact[]>): FactsByTag => x;
