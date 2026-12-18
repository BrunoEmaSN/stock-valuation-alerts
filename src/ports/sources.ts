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
