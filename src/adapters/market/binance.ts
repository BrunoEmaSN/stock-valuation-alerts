import { z } from 'zod';
import { normalizeCandles, onlyClosed } from '../../core/candles';
import type { Candle } from '../../core/types';
import { ProviderError, type MarketDataPort } from '../../ports/market';
import { getJson, type HttpOpts } from './http';
import { parseCanonicalSymbol } from './symbols';

const schema = z.array(z.array(z.unknown()));

/** Fila Binance: [openTime, o, h, l, c, volume, closeTime, ...]. Llegan las más viejas primero. */
export function parseBinance(provider: string, json: unknown): Candle[] {
  const r = schema.safeParse(json);
  if (!r.success) throw new ProviderError(provider, 'parse', 'forma de respuesta inesperada');
  return r.data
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

const INTERVAL = { '15m': '15m', '1h': '1h', '1d': '1d', '1w': '1w' } as const;

interface BinanceFlavor {
  name: string;
  baseUrl: string;
  path: string;
  maxLimit: number;
  perpOnly: boolean;
}

function createBinance(flavor: BinanceFlavor, opts: HttpOpts & { baseUrl?: string }): MarketDataPort {
  const base = opts.baseUrl ?? flavor.baseUrl;
  return {
    name: flavor.name,
    async getCandles(symbol, tf, limit, now) {
      const s = parseCanonicalSymbol(flavor.name, symbol);
      if (flavor.perpOnly && s.kind !== 'PERP') {
        throw new ProviderError(flavor.name, 'unsupported', 'solo símbolos PERP');
      }
      if (limit + 1 > flavor.maxLimit) {
        throw new ProviderError(flavor.name, 'unsupported', `limit máximo ${flavor.maxLimit - 1}`);
      }
      const qs = new URLSearchParams({
        symbol: `${s.base}${s.quote}`,
        interval: INTERVAL[tf],
        limit: String(limit + 1),
      });
      const candles = parseBinance(
        flavor.name,
        await getJson(flavor.name, `${base}${flavor.path}?${qs.toString()}`, opts),
      );
      return onlyClosed(normalizeCandles(candles), tf, now).slice(-limit);
    },
  };
}

/** Futuros USDT-M. Es el host que suele dar 451 desde IPs de datacenter. */
export function createBinanceFutures(opts: HttpOpts & { baseUrl?: string } = {}): MarketDataPort {
  return createBinance(
    { name: 'binance-futures', baseUrl: 'https://fapi.binance.com', path: '/fapi/v1/klines', maxLimit: 1500, perpOnly: true },
    opts,
  );
}

/**
 * Spot por el host de solo datos de mercado. Sirve como PROXY del perpetuo:
 * acepta símbolos PERP y usa el par spot equivalente (precio casi idéntico en BTC/ETH).
 */
export function createBinanceSpot(opts: HttpOpts & { baseUrl?: string } = {}): MarketDataPort {
  return createBinance(
    { name: 'binance-spot', baseUrl: 'https://data-api.binance.vision', path: '/api/v3/klines', maxLimit: 1000, perpOnly: false },
    opts,
  );
}
