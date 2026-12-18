import { ProviderError } from '../ports/errors';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface HttpOpts {
  fetchFn?: FetchFn;
  timeoutMs?: number;
  retries?: number;
  /** encabezados extra (p. ej. el User-Agent que exige la SEC) */
  headers?: Record<string, string>;
}

/**
 * GET con timeout, un reintento para fallas transitorias y errores clasificados.
 * 451/403 -> geo_blocked (no se reintenta); 429/418 -> rate_limited.
 */
async function request<T>(provider: string, url: string, opts: HttpOpts, accept: string, read: (res: Response) => Promise<T>): Promise<T> {
  const fetchFn: FetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retries = opts.retries ?? 1;

  let lastError: ProviderError | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchFn(url, {
        headers: { accept, ...opts.headers },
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
      return await read(res);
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

/** GET JSON (sin validar: el que llama valida con zod). */
export function getJson(provider: string, url: string, opts: HttpOpts = {}): Promise<unknown> {
  return request(provider, url, opts, 'application/json', async (res) => {
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new ProviderError(provider, 'parse', 'la respuesta no es JSON', res.status);
    }
  });
}

/** GET texto (p. ej. un CSV). */
export function getText(provider: string, url: string, opts: HttpOpts = {}): Promise<string> {
  return request(provider, url, opts, 'text/csv, text/plain, */*', (res) => res.text());
}
