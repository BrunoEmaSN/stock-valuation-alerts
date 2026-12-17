import { ProviderError } from '../../ports/market';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface HttpOpts {
  fetchFn?: FetchFn;
  timeoutMs?: number;
  retries?: number;
  /** encabezados extra (p. ej. el User-Agent que exige la SEC) */
  headers?: Record<string, string>;
}

/**
 * GET JSON con timeout, un reintento para fallas transitorias y errores clasificados.
 * 451/403 -> geo_blocked (no se reintenta); 429/418 -> rate_limited.
 */
export async function getJson(provider: string, url: string, opts: HttpOpts = {}): Promise<unknown> {
  const fetchFn: FetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retries = opts.retries ?? 1;

  let lastError: ProviderError | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchFn(url, {
        headers: { accept: 'application/json', ...opts.headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 451 || res.status === 403) {
        throw new ProviderError(provider, 'geo_blocked', `HTTP ${res.status}`, res.status);
      }
      if (res.status === 429 || res.status === 418) {
        throw new ProviderError(provider, 'rate_limited', `HTTP ${res.status}`, res.status);
      }
      if (!res.ok) {
        throw new ProviderError(provider, 'http', `HTTP ${res.status}`, res.status);
      }
      try {
        return await res.json();
      } catch {
        throw new ProviderError(provider, 'parse', 'la respuesta no es JSON', res.status);
      }
    } catch (e) {
      const err =
        e instanceof ProviderError
          ? e
          : new ProviderError(provider, 'network', e instanceof Error ? e.message : String(e));
      lastError = err;
      const retryable = err.kind === 'network' || (err.kind === 'http' && (err.status ?? 0) >= 500);
      if (!retryable || attempt === retries) throw err;
    }
  }
  throw lastError ?? new ProviderError(provider, 'network', 'sin respuesta');
}
