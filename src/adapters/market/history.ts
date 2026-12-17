import { z } from 'zod';
import { normalizeCandles, onlyClosed } from '../../core/candles';
import type { FundingEvent } from '../../core/research/funding';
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
  /** último instante a pedir (por defecto `now`). Para contratos dados de baja: la API no devuelve nada "hasta ahora". */
  toMs?: number;
}

/** Repite el pedido si Bybit responde "demasiados pedidos" (llega con HTTP 200 y retCode 10006), con espera creciente. */
async function withRateLimitRetry<T>(opts: HistoryOptions, call: () => Promise<T>): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = opts.rateLimitRetries ?? 8;
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof ProviderError) || e.kind !== 'rate_limited' || attempt >= retries) throw e;
      await sleep(1000 * (attempt + 1));
    }
  }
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

  const all: Candle[] = [];
  let end = Math.min(now, opts.toMs ?? now);
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({
      category: s.kind === 'PERP' ? 'linear' : 'spot',
      symbol: `${s.base}${s.quote}`,
      interval: INTERVAL[tf],
      limit: String(PAGE),
      end: String(end),
    });
    const rows = await withRateLimitRetry(opts, async () => parseBybit(await getJson(NAME, `${base}/v5/market/kline?${qs.toString()}`, opts)));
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


// ---------------------------------------------------------------------------------------------------------------------
// Funding e instrumentos (solo herramientas de investigación; el Worker no lo usa)
// ---------------------------------------------------------------------------------------------------------------------

export type { FundingEvent };

const envelope = z.object({ retCode: z.number(), retMsg: z.string().optional(), result: z.unknown().optional() });
const RATE_LIMIT_CODES = new Set([10006, 10018]);

/** Valida el sobre `{retCode, result}` de Bybit y devuelve `result`. Errores clasificados como en `parseBybit`. */
function unwrap(json: unknown): unknown {
  const r = envelope.safeParse(json);
  if (!r.success) throw new ProviderError(NAME, 'parse', 'forma de respuesta inesperada');
  if (r.data.retCode !== 0) {
    throw new ProviderError(NAME, RATE_LIMIT_CODES.has(r.data.retCode) ? 'rate_limited' : 'http', `retCode ${r.data.retCode}: ${r.data.retMsg ?? ''}`);
  }
  return r.data.result;
}

const fundingResult = z.object({ list: z.array(z.object({ fundingRate: z.string(), fundingRateTimestamp: z.string() })) });

export function parseFunding(json: unknown): FundingEvent[] {
  const r = fundingResult.safeParse(unwrap(json));
  if (!r.success) throw new ProviderError(NAME, 'parse', 'funding: forma de respuesta inesperada');
  return r.data.list.map((x) => ({ t: Number(x.fundingRateTimestamp), rate: Number(x.fundingRate) })).filter((e) => Number.isFinite(e.t) && Number.isFinite(e.rate));
}

/**
 * Historial de funding de un perpetuo entre `fromMs` y `toMs`, paginando hacia atrás (200 eventos por pedido).
 * Devuelve eventos ascendentes y sin duplicados.
 */
export async function fetchBybitFunding(symbol: string, fromMs: number, toMs: number, opts: HistoryOptions = {}): Promise<FundingEvent[]> {
  const s = parseCanonicalSymbol(NAME, symbol);
  if (s.kind !== 'PERP') throw new ProviderError(NAME, 'unsupported', 'el funding solo existe en perpetuos');
  const base = opts.baseUrl ?? 'https://api.bybit.com';
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pause = opts.pauseMs ?? 250;
  const maxPages = opts.maxPages ?? 200;

  const byT = new Map<number, FundingEvent>();
  let end = toMs;
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({ category: 'linear', symbol: `${s.base}${s.quote}`, limit: '200', endTime: String(end) });
    const rows = await withRateLimitRetry(opts, async () => parseFunding(await getJson(NAME, `${base}/v5/market/funding/history?${qs.toString()}`, opts)));
    if (rows.length === 0) break;
    for (const e of rows) byT.set(e.t, e);
    const oldest = Math.min(...rows.map((e) => e.t));
    if (oldest <= fromMs) break;
    if (oldest - 1 >= end) throw new ProviderError(NAME, 'parse', 'la paginación del funding no avanza');
    end = oldest - 1;
    await sleep(pause);
  }
  return [...byT.values()].filter((e) => e.t >= fromMs && e.t <= toMs).sort((a, b) => a.t - b.t);
}

export interface InstrumentInfo {
  /** símbolo canónico, p. ej. `BTC-USDT-PERP` */
  symbol: string;
  status: 'Trading' | 'Closed';
  launchMs: number;
  /** momento de la baja; 0 si sigue operando */
  deliveryMs: number;
}

const instrumentsResult = z.object({
  list: z.array(
    z.object({
      symbol: z.string(),
      baseCoin: z.string(),
      quoteCoin: z.string(),
      contractType: z.string(),
      status: z.string(),
      launchTime: z.string(),
      deliveryTime: z.string().optional(),
    }),
  ),
  nextPageCursor: z.string().optional(),
});

/** Todos los perpetuos lineales USDT que Bybit listó: los que operan (`Trading`) y los dados de baja (`Closed`). */
export async function fetchBybitInstruments(opts: HistoryOptions = {}): Promise<InstrumentInfo[]> {
  const base = opts.baseUrl ?? 'https://api.bybit.com';
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pause = opts.pauseMs ?? 250;
  const out = new Map<string, InstrumentInfo>();
  for (const status of ['Trading', 'Closed'] as const) {
    let cursor = '';
    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams({ category: 'linear', status, limit: '1000' });
      if (cursor) qs.set('cursor', cursor);
      const res = await withRateLimitRetry(opts, async () => {
        const r = instrumentsResult.safeParse(unwrap(await getJson(NAME, `${base}/v5/market/instruments-info?${qs.toString()}`, opts)));
        if (!r.success) throw new ProviderError(NAME, 'parse', 'instrumentos: forma de respuesta inesperada');
        return r.data;
      });
      for (const x of res.list) {
        if (x.contractType !== 'LinearPerpetual' || x.quoteCoin !== 'USDT' || x.status !== status) continue;
        if (x.symbol !== `${x.baseCoin}${x.quoteCoin}`) continue; // no se puede pedir con el símbolo canónico
        out.set(`${x.baseCoin}-USDT-PERP`, { symbol: `${x.baseCoin}-USDT-PERP`, status, launchMs: Number(x.launchTime), deliveryMs: Number(x.deliveryTime ?? 0) });
      }
      cursor = res.nextPageCursor ?? '';
      if (!cursor) break;
      await sleep(pause);
    }
  }
  return [...out.values()];
}
