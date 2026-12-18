import type { InsiderFiling } from '../core/insiders';
import type { FactsByTag } from '../core/valuation/facts';
import type { PriceSeries } from '../core/valuation/point';

/** Balances presentados (spec §4.1: SEC EDGAR, sin alternativa gratuita). */
export interface FundamentalsPort {
  readonly name: string;
  /** cifras normalizadas: solo USD y acciones; error clasificado (`ProviderError`) si la fuente falla */
  companyFacts(cik: string): Promise<FactsByTag>;
}

/** Precios de la unidad cotizada, ajustados solo por desdoblamientos (nunca por dividendos). */
export interface PricesPort {
  readonly name: string;
  history(ticker: string, from: string, to: string): Promise<PriceSeries>;
}

/** Bono de EE.UU. a 10 años: el último dato con fecha <= `asOf`, en fracción (0.045). */
export interface RatePort {
  readonly name: string;
  tenYear(asOf: string): Promise<{ date: string; value: number }>;
}

/** Ticker → empresa en la SEC (para el informe de una acción que no está en la lista, spec §6.7). */
export interface TickerDirectoryPort {
  readonly name: string;
  /** undefined si la SEC no conoce el ticker */
  lookup(ticker: string): Promise<{ cik: string; name: string } | undefined>;
}

/** Una presentación del listado de la SEC (`submissions`). */
export interface FilingRef {
  accession: string;
  filed: string;
  form: string;
  /** ítems (solo 8-K), p. ej. ['5.02', '9.01'] */
  items: string[];
  primaryDocument: string;
}

/** Presentaciones de una empresa en la SEC (spec §6.7: equipo directivo). */
export interface FilingsPort {
  readonly name: string;
  /**
   * Presentaciones recientes, de la más nueva a la más vieja. `coversFrom` = la fecha más vieja que el listado cubre
   * entera (el listado reciente de la SEC trae hasta ~1000; si hay más, las viejas quedan afuera y se dice).
   */
  list(cik: string): Promise<{ filings: FilingRef[]; coversFrom: string }>;
  /** formulario 4 leído y validado */
  insiderFiling(cik: string, ref: FilingRef): Promise<InsiderFiling>;
  /** URL pública del documento principal */
  documentUrl(cik: string, ref: FilingRef): string;
}
