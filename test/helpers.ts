import type { Candle } from '../src/core/types';
import type { FetchFn } from '../src/adapters/market/http';

/** Múltiplo exacto de 15 min. */
export const T0 = 1_765_800_000_000;
export const STEP = 900_000;

/** 4 velas de 15m; la 4ta sigue abierta en NOW. */
export const canonical: Candle[] = [0, 1, 2, 3].map((i) => ({
  t: T0 + i * STEP,
  o: 100 + i,
  h: 102 + i,
  l: 99 + i,
  c: 101 + i,
  v: 10 + i,
}));
export const NOW = T0 + 3 * STEP + 300_000;
export const closedCanonical = canonical.slice(0, 3);

const s = (n: number) => String(n);

export const okxBody = () => ({
  code: '0',
  msg: '',
  data: [...canonical].reverse().map((c) => [
    s(c.t), s(c.o), s(c.h), s(c.l), s(c.c), s(c.v), s(c.v), s(c.v * c.c),
    c.t + STEP <= NOW ? '1' : '0',
  ]),
});

export const bybitBody = () => ({
  retCode: 0,
  retMsg: 'OK',
  result: {
    category: 'linear',
    symbol: 'BTCUSDT',
    list: [...canonical].reverse().map((c) => [s(c.t), s(c.o), s(c.h), s(c.l), s(c.c), s(c.v), s(c.v * c.c)]),
  },
});

export const binanceBody = () =>
  canonical.map((c) => [c.t, s(c.o), s(c.h), s(c.l), s(c.c), s(c.v), c.t + STEP - 1, '0', 1, '0', '0', '0']);

export const jsonFetch =
  (body: unknown, status = 200): FetchFn =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const textFetch =
  (text: string, status = 200): FetchFn =>
  async () =>
    new Response(text, { status });
