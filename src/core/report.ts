/**
 * Informe a pedido de una acción (spec §6.7): la evaluación de hoy (con el valor intrínseco), las tablas de 10
 * ejercicios y el DCF año por año. Puro: arma el contenido; bajar los datos y guardarlo es de `app`.
 */
import type { ReportConfig, ValuationConfig } from './config';
import { buildPeople, type People, type PeopleData } from './insiders';
import type { Evaluation } from './valuation/evaluate';
import { TAGS, knownBefore, latestInstant, type FactsByTag } from './valuation/facts';
import { dcfSchedule, type DcfSchedule } from './valuation/intrinsic';
import type { WatchEntry } from './valuation/point';
import { financialTables, type FinancialTables } from './valuation/tables';

export interface Informe {
  /**
   * 2: gestión del capital y medianas de la asignación; 3: capital invertido según `deducts` y reinversión con
   * adquisiciones; 4: equipo directivo. Los anteriores no se leen: se piden de nuevo.
   */
  v: 4;
  ticker: string;
  name: string;
  cik: string;
  /** día evaluado (cierre del día hábil anterior) */
  asOf: string;
  /** false = ticker de fuera de la lista: múltiplo principal y prima por defecto (el informe lo aclara) */
  inList: boolean;
  primary: WatchEntry['primary'];
  riskPremium: number;
  /** ausente si no hubo precio (las tablas no lo necesitan) */
  evaluation?: Evaluation;
  tables: FinancialTables;
  /** el DCF año por año del valor intrínseco, si lo hay */
  dcf?: DcfSchedule;
  /** de dónde salió cada dato */
  sources: { facts: string; prices?: string; rate?: string };
  /** equipo directivo (spec §6.7): ausente si no se buscó (uso local sin conexión a la SEC) */
  people?: People;
}

/** Entrada para un ticker que no está en la lista (spec §6.7): valores por defecto. */
export function defaultEntry(ticker: string, cik: string, name: string, report: ReportConfig): WatchEntry {
  return { ticker, name, cik, primary: report.defaultPrimary, sharesPerUnit: 1, riskPremium: report.defaultRiskPremium };
}

export interface InformeInput {
  entry: WatchEntry;
  inList: boolean;
  facts: FactsByTag;
  evaluation?: Evaluation;
  asOf: string;
  sources: Informe['sources'];
  people?: PeopleData;
}

/**
 * Las tablas usan las cifras presentadas antes del día del precio de la evaluación (o del día evaluado si no hubo
 * precio): las mismas que vio el valor intrínseco, sin mirar el futuro.
 */
export function buildInforme(input: InformeInput, cfg: ValuationConfig, report: ReportConfig): Informe {
  const { entry, evaluation } = input;
  const cutoff = evaluation?.today?.priceDate ?? input.asOf;
  const iv = evaluation?.intrinsic;
  const ic = cfg.intrinsic;
  return {
    v: 4,
    ticker: entry.ticker,
    name: entry.name,
    cik: entry.cik,
    asOf: input.asOf,
    inList: input.inList,
    primary: entry.primary,
    riskPremium: entry.riskPremium,
    ...(evaluation ? { evaluation } : {}),
    tables: financialTables(knownBefore(input.facts, cutoff), cfg, report),
    ...(iv?.ok ? { dcf: dcfSchedule(iv.value.fcf0, iv.value.growth, iv.value.discountRate, iv.value.terminalGrowth, ic.projectionYears) } : {}),
    sources: input.sources,
    ...(input.people
      ? { people: buildPeople(input.people, input.asOf, latestInstant(knownBefore(input.facts, input.asOf), TAGS.sharesOutstanding, cfg.periods)?.value ?? null, report) }
      : {}),
  };
}
