import { z } from 'zod';
import { normalizeCandles, onlyClosed } from '../../core/candles';
import type { Candle, Tf } from '../../core/types';
import { ProviderError, type MarketDataPort } from '../../ports/market';
import { getJson, type HttpOpts } from './http';
import { parseCanonicalSymbol } from './symbols';

const NAME = 'okx';
// OKX: "1D" abre a las 00:00 UTC+8; "1Dutc" abre a las 00:00 UTC (lo que queremos).
// La semanal no está verificada en OKX (el endpoint respondió 403 al probarla): se declara no soportada.
const BAR: Record<Exclude<Tf, '1w'>, string> = { '15m': '15m', '1h': '1H', '1d': '1Dutc' };
const PAGE_MAX = 300;
const MAX_PAGES = 10;

const schema = z.object({
  code: z.string(),
  msg: z.string().optional(),
  data: z.array(z.array(z.string())).default([]),
});

/** Fila OKX: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]. Llegan las más nuevas primero. */
export function parseOkx(json: unknown): { candles: Candle[]; rawCount: number } {
  const r = schema.safeParse(json);
  if (!r.success) throw new ProviderError(NAME, 'parse', 'forma de respuesta inesperada');
  if (r.data.code !== '0') {
    throw new ProviderError(NAME, 'http', `code ${r.data.code}: ${r.data.msg ?? ''}`);
  }
  const candles: Candle[] = [];
  for (const row of r.data.data) {
    if (row.length < 6) continue;
    if (row[8] === '0') continue; // vela todavía sin confirmar
    candles.push({
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5]),
    });
  }
  return { candles, rawCount: r.data.data.length };
}

export interface OkxOptions extends HttpOpts {
  baseUrl?: string;
}

export function createOkx(opts: OkxOptions = {}): MarketDataPort {
  const base = opts.baseUrl ?? 'https://www.okx.com';
  return {
    name: NAME,
    async getCandles(symbol, tf, limit, now) {
      if (tf === '1w') throw new ProviderError(NAME, 'unsupported', 'la temporalidad semanal no está verificada en OKX');
      const s = parseCanonicalSymbol(NAME, symbol);
      const instId = s.kind === 'PERP' ? `${s.base}-${s.quote}-SWAP` : `${s.base}-${s.quote}`;
      const need = limit + 1; // +1 por la vela en curso, que se descarta
      const collected: Candle[] = [];
      let after: number | undefined;

      for (let page = 0; page < MAX_PAGES && collected.length < need; page++) {
        const requested = Math.min(PAGE_MAX, need - collected.length);
        const qs = new URLSearchParams({ instId, bar: BAR[tf], limit: String(requested) });
        if (after !== undefined) qs.set('after', String(after));
        const { candles, rawCount } = parseOkx(
          await getJson(NAME, `${base}/api/v5/market/candles?${qs.toString()}`, opts),
        );
        const sorted = normalizeCandles(candles);
        const oldest = sorted[0];
        if (!oldest) break;
        collected.push(...sorted);
        after = oldest.t;
        if (rawCount < requested) break; // no hay más historia
      }
      return onlyClosed(normalizeCandles(collected), tf, now).slice(-limit);
    },
  };
}
