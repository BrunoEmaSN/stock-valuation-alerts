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
