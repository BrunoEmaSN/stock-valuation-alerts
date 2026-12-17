import { normalizeCandles, onlyClosed } from '../../core/candles';
import type { Candle, Tf } from '../../core/types';
import { ProviderError } from '../../ports/market';
import { parseBybit } from './bybit';
import { getJson, type HttpOpts } from './http';
import { parseCanonicalSymbol } from './symbols';

const NAME = 'bybit';
const INTERVAL: Record<Tf, string> = { '15m': '15', '1h': '60', '1d': 'D', '1w': 'W' };
const PAGE = 1000;

export interface HistoryOptions extends HttpOpts {
  baseUrl?: string;
  /** pausa entre pedidos para no pegarle al límite de la API */
  pauseMs?: number;
  /** tope de pedidos (corta bucles ante una API que no avanza) */
  maxPages?: number;
  sleep?: (ms: number) => Promise<void>;
  /** reintentos ante rate limit, con espera creciente (1 s, 2 s, 3 s…) */
  rateLimitRetries?: number;
}

/**
 * Historia de velas CERRADAS de Bybit entre `fromMs` y `now`, paginando hacia atrás
 * (cada pedido trae hasta 1000 velas, las más nuevas primero). Solo para backtest/herramientas:
 * el Worker en producción no la usa. Devuelve velas ascendentes, sin duplicados.
 */
export async function fetchBybitHistory(
  symbol: string,
  tf: Tf,
  fromMs: number,
  now: number,
  opts: HistoryOptions = {},
): Promise<Candle[]> {
  const s = parseCanonicalSymbol(NAME, symbol);
  const base = opts.baseUrl ?? 'https://api.bybit.com';
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pause = opts.pauseMs ?? 250;
  const maxPages = opts.maxPages ?? 500;
  const retries = opts.rateLimitRetries ?? 8;

  const all: Candle[] = [];
  let end = now;
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({
      category: s.kind === 'PERP' ? 'linear' : 'spot',
      symbol: `${s.base}${s.quote}`,
      interval: INTERVAL[tf],
      limit: String(PAGE),
      end: String(end),
    });
    let rows: Candle[] | undefined;
    for (let attempt = 0; rows === undefined; attempt++) {
      try {
        rows = parseBybit(await getJson(NAME, `${base}/v5/market/kline?${qs.toString()}`, opts));
      } catch (e) {
        if (!(e instanceof ProviderError) || e.kind !== 'rate_limited' || attempt >= retries) throw e;
        await sleep(1000 * (attempt + 1));
      }
    }
    if (rows.length === 0) break;
    all.push(...rows);
    const oldest = Math.min(...rows.map((c) => c.t));
    if (oldest <= fromMs) break;
    if (oldest - 1 >= end) {
      throw new ProviderError(NAME, 'parse', 'la paginación no avanza (la API devolvió las mismas velas)');
    }
    end = oldest - 1;
    await sleep(pause);
  }
  return onlyClosed(normalizeCandles(all), tf, now).filter((c) => c.t >= fromMs);
}
