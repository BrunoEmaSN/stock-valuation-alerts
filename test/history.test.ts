import { describe, expect, it } from 'vitest';
import { parseBybit } from '../src/adapters/market/bybit';
import { fetchBybitHistory } from '../src/adapters/market/history';
import type { FetchFn } from '../src/adapters/market/http';
import { ProviderError } from '../src/ports/market';

const STEP = 900_000;
const T0 = 1_765_800_000_000;
const N = 25;
const all = Array.from({ length: N }, (_, i) => T0 + i * STEP);
const row = (t: number) => [String(t), '100', '102', '99', '101', '5', '500'];

/** API falsa estilo Bybit: respeta `end` y `limit`, devuelve las más nuevas primero. */
function fakeApi(limitCap = 10): { fetchFn: FetchFn; ends: number[] } {
  const ends: number[] = [];
  const fetchFn: FetchFn = async (url) => {
    const q = new URL(url).searchParams;
    const end = Number(q.get('end'));
    ends.push(end);
    const n = Math.min(Number(q.get('limit')), limitCap);
    const list = all.filter((t) => t <= end).reverse().slice(0, n).map(row);
    return new Response(JSON.stringify({ retCode: 0, result: { list } }), { status: 200 });
  };
  return { fetchFn, ends };
}
const sleep = async () => {};

describe('fetchBybitHistory — rate limit', () => {
  const limited = () => new Response(JSON.stringify({ retCode: 10006, retMsg: 'Too many visits.', result: {} }), { status: 200 });

  it('reintenta con espera creciente y sigue donde estaba', async () => {
    const inner = fakeApi(100).fetchFn;
    let calls = 0;
    const waits: number[] = [];
    const fetchFn: FetchFn = async (url, init) => (calls++ < 2 ? limited() : inner(url, init));
    const r = await fetchBybitHistory('BTC-USDT-PERP', '15m', T0, T0 + N * STEP, { fetchFn, sleep: async (ms) => void waits.push(ms) });
    expect(r.map((c) => c.t)).toEqual(all);
    expect(waits.slice(0, 2)).toEqual([1000, 2000]);
  });

  it('si el rate limit no cede, falla con el motivo correcto (no como "parse")', async () => {
    await expect(
      fetchBybitHistory('BTC-USDT-PERP', '15m', T0, T0 + N * STEP, { fetchFn: async () => limited(), sleep, rateLimitRetries: 2 }),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

describe('fetchBybitHistory (paginación hacia atrás)', () => {
  it('junta varias páginas en una serie ascendente, completa y sin duplicados', async () => {
    const { fetchFn, ends } = fakeApi(10);
    const now = T0 + N * STEP;
    const r = await fetchBybitHistory('BTC-USDT-PERP', '15m', T0, now, { fetchFn, sleep });
    expect(r.map((c) => c.t)).toEqual(all);
    expect(ends.length).toBe(3); // 25 velas / 10 por página
  });

  it('respeta el límite inferior (fromMs)', async () => {
    const { fetchFn } = fakeApi(10);
    const from = T0 + 12 * STEP;
    const r = await fetchBybitHistory('BTC-USDT-PERP', '15m', from, T0 + N * STEP, { fetchFn, sleep });
    expect(r[0]?.t).toBe(from);
    expect(r.at(-1)?.t).toBe(all.at(-1));
  });

  it('descarta la vela en curso', async () => {
    const { fetchFn } = fakeApi(100);
    const now = T0 + (N - 1) * STEP + 1000; // la última vela todavía no cerró
    const r = await fetchBybitHistory('BTC-USDT-PERP', '15m', T0, now, { fetchFn, sleep });
    expect(r.at(-1)?.t).toBe(all[N - 2]);
  });

  it('si la API no avanza, falla en vez de quedarse en bucle', async () => {
    const fetchFn: FetchFn = async () =>
      new Response(JSON.stringify({ retCode: 0, result: { list: [row(T0 + 5 * STEP)] } }), { status: 200 });
    await expect(
      fetchBybitHistory('BTC-USDT-PERP', '15m', T0, T0 + 5 * STEP, { fetchFn, sleep }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('símbolo inválido -> unsupported', async () => {
    await expect(fetchBybitHistory('BTCUSDT', '15m', T0, T0 + STEP, { sleep })).rejects.toMatchObject({ kind: 'unsupported' });
  });
});

describe('parseBybit — errores', () => {
  it('rate limit (result vacío): se clasifica como rate_limited, no como parse', () => {
    const body = { retCode: 10006, retMsg: 'Too many visits.', result: {} };
    expect(() => parseBybit(body)).toThrowError(expect.objectContaining({ kind: 'rate_limited' }));
  });
  it('otro retCode distinto de 0: http', () => {
    expect(() => parseBybit({ retCode: 10001, retMsg: 'params error', result: {} })).toThrowError(expect.objectContaining({ kind: 'http' }));
  });
  it('retCode 0 sin lista: parse', () => {
    expect(() => parseBybit({ retCode: 0, result: {} })).toThrowError(expect.objectContaining({ kind: 'parse' }));
  });
  it('forma inesperada: parse', () => {
    expect(() => parseBybit({ hola: 1 })).toThrowError(expect.objectContaining({ kind: 'parse' }));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// toMs, funding e instrumentos
// ---------------------------------------------------------------------------------------------------------------------
import { fetchBybitFunding, fetchBybitInstruments, parseFunding } from '../src/adapters/market/history';

describe('fetchBybitHistory con toMs (contratos dados de baja)', () => {
  it('pide hasta toMs y no hasta "ahora"', async () => {
    const { fetchFn, ends } = fakeApi(100);
    const lastAlive = all[10] as number;
    const r = await fetchBybitHistory('BTC-USDT-PERP', '15m', T0, T0 + 1000 * STEP, { fetchFn, sleep, toMs: lastAlive });
    expect(ends[0]).toBe(lastAlive);
    expect(r.map((c) => c.t)).toEqual(all.slice(0, 11));
  });
});

const FT0 = 1_700_000_000_000;
const H8 = 8 * 3_600_000;
const events = Array.from({ length: 450 }, (_, i) => FT0 + i * H8);
const fundingRow = (t: number, i: number) => ({ fundingRate: (0.0001 * (1 + (i % 3))).toFixed(8), fundingRateTimestamp: String(t), symbol: 'X' });

/** API de funding falsa: respeta endTime y limit (máx. 200), más nuevos primero. */
function fakeFunding(): { fetchFn: FetchFn; ends: number[] } {
  const ends: number[] = [];
  const fetchFn: FetchFn = async (url) => {
    const q = new URL(url).searchParams;
    const end = Number(q.get('endTime'));
    ends.push(end);
    const list = events
      .map((t, i) => ({ t, i }))
      .filter((e) => e.t <= end)
      .reverse()
      .slice(0, Math.min(Number(q.get('limit')), 200))
      .map((e) => fundingRow(e.t, e.i));
    return new Response(JSON.stringify({ retCode: 0, result: { list } }), { status: 200 });
  };
  return { fetchFn, ends };
}

describe('fetchBybitFunding', () => {
  it('pagina hacia atrás y devuelve todos los eventos pedidos, ascendentes y sin duplicados', async () => {
    const { fetchFn, ends } = fakeFunding();
    const r = await fetchBybitFunding('BTC-USDT-PERP', events[0] as number, events[449] as number, { fetchFn, sleep });
    expect(r.map((e) => e.t)).toEqual(events);
    expect(ends.length).toBe(3); // 200 + 200 + 50
    expect(r[0]).toEqual({ t: events[0], rate: 0.0001 });
  });
  it('respeta el rango: no devuelve eventos fuera de [from, to]', async () => {
    const { fetchFn } = fakeFunding();
    const r = await fetchBybitFunding('BTC-USDT-PERP', events[100] as number, events[300] as number, { fetchFn, sleep });
    expect(r[0]!.t).toBe(events[100]);
    expect(r[r.length - 1]!.t).toBe(events[300]);
    expect(r).toHaveLength(201);
  });
  it('sin eventos: devuelve vacío', async () => {
    const fetchFn: FetchFn = async () => new Response(JSON.stringify({ retCode: 0, result: { list: [] } }), { status: 200 });
    expect(await fetchBybitFunding('BTC-USDT-PERP', 0, 10, { fetchFn, sleep })).toEqual([]);
  });
  it('reintenta ante rate limit y falla con el motivo correcto si no cede', async () => {
    const limited = async () => new Response(JSON.stringify({ retCode: 10006, result: {} }), { status: 200 });
    await expect(fetchBybitFunding('BTC-USDT-PERP', 0, 10, { fetchFn: limited, sleep, rateLimitRetries: 1 })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
  it('un spot no tiene funding', async () => {
    await expect(fetchBybitFunding('BTC-USDT-SPOT', 0, 10, { sleep })).rejects.toMatchObject({ kind: 'unsupported' });
  });
  it('la paginación que no avanza corta con error en vez de colgarse', async () => {
    const fetchFn: FetchFn = async () => new Response(JSON.stringify({ retCode: 0, result: { list: [fundingRow(5000, 0)] } }), { status: 200 });
    await expect(fetchBybitFunding('BTC-USDT-PERP', 0, 5000, { fetchFn, sleep })).rejects.toMatchObject({ kind: 'parse' });
  });
  it('parseFunding: rechaza formas inesperadas y descarta filas no numéricas', () => {
    expect(() => parseFunding({ retCode: 0, result: { list: 'no' } })).toThrow(ProviderError);
    expect(() => parseFunding({ retCode: 10001, retMsg: 'x', result: {} })).toThrow(ProviderError);
    expect(parseFunding({ retCode: 0, result: { list: [{ fundingRate: 'abc', fundingRateTimestamp: '1' }, { fundingRate: '0.0001', fundingRateTimestamp: '2' }] } })).toEqual([{ t: 2, rate: 0.0001 }]);
  });
});

describe('fetchBybitInstruments', () => {
  const inst = (symbol: string, o: Record<string, string> = {}) => ({ symbol: `${symbol}USDT`, baseCoin: symbol, quoteCoin: 'USDT', contractType: 'LinearPerpetual', status: 'Trading', launchTime: '1600000000000', deliveryTime: '0', ...o });
  const respond = (list: unknown[], cursor = '') => new Response(JSON.stringify({ retCode: 0, result: { list, nextPageCursor: cursor } }), { status: 200 });

  it('junta Trading y Closed, pagina con cursor y descarta lo que no es perpetuo USDT', async () => {
    const urls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      urls.push(url);
      const q = new URL(url).searchParams;
      if (q.get('status') === 'Trading') return respond([inst('BTC'), inst('ETH', { contractType: 'LinearFutures' }), inst('XRP', { quoteCoin: 'USDC' })]);
      if (!q.get('cursor')) return respond([inst('LUNA', { status: 'Closed', deliveryTime: '1652000000000' })], 'CUR%3D1');
      return respond([inst('FTT', { status: 'Closed', deliveryTime: '1668000000000' }), inst('ZZZ', { status: 'PendingOpen' })]);
    };
    const r = await fetchBybitInstruments({ fetchFn, sleep });
    expect(r.map((x) => `${x.symbol}:${x.status}`)).toEqual(['BTC-USDT-PERP:Trading', 'LUNA-USDT-PERP:Closed', 'FTT-USDT-PERP:Closed']);
    expect(r[1]).toMatchObject({ launchMs: 1_600_000_000_000, deliveryMs: 1_652_000_000_000 });
    expect(r[0]!.deliveryMs).toBe(0);
    expect(urls.some((u) => u.includes('cursor=CUR%253D1'))).toBe(true); // el cursor viaja codificado una sola vez por URLSearchParams
  });
  it('símbolos con prefijo numérico (1000PEPE) quedan bien formados', async () => {
    const fetchFn: FetchFn = async (url) => (new URL(url).searchParams.get('status') === 'Trading' ? respond([inst('1000PEPE')]) : respond([]));
    expect((await fetchBybitInstruments({ fetchFn, sleep }))[0]!.symbol).toBe('1000PEPE-USDT-PERP');
  });
});
