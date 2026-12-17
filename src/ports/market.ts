import type { Candle, Tf } from '../core/types';

export type ProviderErrorKind =
  | 'geo_blocked'
  | 'rate_limited'
  | 'http'
  | 'network'
  | 'parse'
  | 'unsupported';

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly kind: ProviderErrorKind,
    detail: string,
    readonly status?: number,
  ) {
    super(`[${provider}] ${kind}: ${detail}`);
    this.name = 'ProviderError';
  }
}

/**
 * Contrato que cumple cada proveedor de datos.
 * - símbolo canónico: BASE-QUOTE-PERP | BASE-QUOTE-SPOT (ej. BTC-USDT-PERP)
 * - devuelve SOLO velas cerradas, ascendentes, numéricas, sin duplicados
 * - `now` entra por parámetro (ms UTC): el núcleo y los tests nunca dependen del reloj
 */
export interface MarketDataPort {
  readonly name: string;
  getCandles(symbol: string, tf: Tf, limit: number, now: number): Promise<Candle[]>;
}
