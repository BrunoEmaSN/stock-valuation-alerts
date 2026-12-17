import { z } from 'zod';
import { normalizeCandles, onlyClosed } from '../../core/candles';
import type { Candle, Tf } from '../../core/types';
import { ProviderError, type MarketDataPort } from '../../ports/market';
import { getJson, type HttpOpts } from './http';
import { parseCanonicalSymbol } from './symbols';

const NAME = 'bybit';
const INTERVAL: Record<Tf, string> = { '15m': '15', '1h': '60', '1d': 'D' };
const MAX = 1000;

const schema = z.object({
  retCode: z.number(),
  retMsg: z.string().optional(),
  result: z.object({ list: z.array(z.array(z.string())) }).optional(),
});

/** Fila Bybit: [start, o, h, l, c, volume, turnover]. Llegan las más nuevas primero. */
export function parseBybit(json: unknown): Candle[] {
  const r = schema.safeParse(json);
  if (!r.success) throw new ProviderError(NAME, 'parse', 'forma de respuesta inesperada');
  if (r.data.retCode !== 0) {
    throw new ProviderError(NAME, 'http', `retCode ${r.data.retCode}: ${r.data.retMsg ?? ''}`);
  }
  if (!r.data.result) throw new ProviderError(NAME, 'parse', 'falta result.list');
  return r.data.result.list
    .filter((row) => row.length >= 6)
    .map((row) => ({
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5]),
    }));
}

export interface BybitOptions extends HttpOpts {
  baseUrl?: string;
}

export function createBybit(opts: BybitOptions = {}): MarketDataPort {
  const base = opts.baseUrl ?? 'https://api.bybit.com';
  return {
    name: NAME,
    async getCandles(symbol, tf, limit, now) {
      const s = parseCanonicalSymbol(NAME, symbol);
      if (limit + 1 > MAX) {
        throw new ProviderError(NAME, 'unsupported', `limit máximo ${MAX - 1}`);
      }
      const qs = new URLSearchParams({
        category: s.kind === 'PERP' ? 'linear' : 'spot',
        symbol: `${s.base}${s.quote}`,
        interval: INTERVAL[tf],
        limit: String(limit + 1),
      });
      const candles = parseBybit(await getJson(NAME, `${base}/v5/market/kline?${qs.toString()}`, opts));
      return onlyClosed(normalizeCandles(candles), tf, now).slice(-limit);
    },
  };
}
