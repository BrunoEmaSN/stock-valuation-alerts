/** Clasificación de los errores de cualquier proveedor externo (datos, notificaciones…). */
export type ProviderErrorKind = 'geo_blocked' | 'rate_limited' | 'http' | 'network' | 'parse' | 'unsupported';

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
