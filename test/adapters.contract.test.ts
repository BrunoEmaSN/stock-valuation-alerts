import { describe, expect, it } from 'vitest';
import { createBinanceFutures, createBinanceSpot } from '../src/adapters/market/binance';
import { createBybit } from '../src/adapters/market/bybit';
import type { FetchFn } from '../src/adapters/market/http';
import { createOkx } from '../src/adapters/market/okx';
import { ProviderError, type MarketDataPort } from '../src/ports/market';
import { NOW, binanceBody, bybitBody, closedCanonical, jsonFetch, okxBody, textFetch } from './helpers';

type Case = [string, (f: FetchFn) => MarketDataPort, () => unknown];

const cases: Case[] = [
  ['okx', (f) => createOkx({ fetchFn: f, retries: 0 }), okxBody],
  ['bybit', (f) => createBybit({ fetchFn: f, retries: 0 }), bybitBody],
  ['binance-futures', (f) => createBinanceFutures({ fetchFn: f, retries: 0 }), binanceBody],
  ['binance-spot', (f) => createBinanceSpot({ fetchFn: f, retries: 0 }), binanceBody],
];

async function kindOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e instanceof ProviderError ? e.kind : `other:${String(e)}`;
  }
}

describe.each(cases)('contrato de proveedor: %s', (name, make, body) => {
  it('tiene el nombre esperado', () => {
    expect(make(jsonFetch(body())).name).toBe(name);
  });

  it('devuelve velas ascendentes, numéricas y solo cerradas', async () => {
    const out = await make(jsonFetch(body())).getCandles('BTC-USDT-PERP', '15m', 10, NOW);
    expect(out).toEqual(closedCanonical);
  });

  it('respeta limit (las N más recientes)', async () => {
    const out = await make(jsonFetch(body())).getCandles('BTC-USDT-PERP', '15m', 2, NOW);
    expect(out).toEqual(closedCanonical.slice(1));
  });

  it('clasifica 451 como geo_blocked', async () => {
    const k = await kindOf(make(textFetch('blocked', 451)).getCandles('BTC-USDT-PERP', '15m', 5, NOW));
    expect(k).toBe('geo_blocked');
  });

  it('clasifica 429 como rate_limited', async () => {
    const k = await kindOf(make(textFetch('slow down', 429)).getCandles('BTC-USDT-PERP', '15m', 5, NOW));
    expect(k).toBe('rate_limited');
  });

  it('clasifica JSON inválido como parse', async () => {
    const k = await kindOf(make(textFetch('<html>no json</html>')).getCandles('BTC-USDT-PERP', '15m', 5, NOW));
    expect(k).toBe('parse');
  });

  it('rechaza símbolos que no son canónicos', async () => {
    const k = await kindOf(make(jsonFetch(body())).getCandles('BTCUSDT', '15m', 5, NOW));
    expect(k).toBe('unsupported');
  });

  it('reintenta una vez ante error de red y se recupera', async () => {
    let calls = 0;
    const flaky: FetchFn = async (u, i) => {
      calls++;
      if (calls === 1) throw new Error('socket hang up');
      return jsonFetch(body())(u, i);
    };
    // misma fábrica pero con 1 reintento
    const p = (
      {
        okx: () => createOkx({ fetchFn: flaky, retries: 1 }),
        bybit: () => createBybit({ fetchFn: flaky, retries: 1 }),
        'binance-futures': () => createBinanceFutures({ fetchFn: flaky, retries: 1 }),
        'binance-spot': () => createBinanceSpot({ fetchFn: flaky, retries: 1 }),
      } as Record<string, () => MarketDataPort>
    )[name]!();
    const out = await p.getCandles('BTC-USDT-PERP', '15m', 10, NOW);
    expect(out).toEqual(closedCanonical);
    expect(calls).toBe(2);
  });
});

describe('okx: particularidades', () => {
  it('usa 1Dutc para velas diarias (alineadas a UTC)', async () => {
    const urls: string[] = [];
    const f: FetchFn = async (u) => {
      urls.push(u);
      return new Response(JSON.stringify({ code: '0', data: [] }));
    };
    await createOkx({ fetchFn: f }).getCandles('BTC-USDT-PERP', '1d', 5, NOW);
    expect(urls[0]).toContain('bar=1Dutc');
    expect(urls[0]).toContain('instId=BTC-USDT-SWAP');
  });

  it('pagina cuando limit > 300', async () => {
    const T = 1_765_800_000_000;
    const all = Array.from({ length: 600 }, (_, k) => T - k * 900_000); // más nueva primero
    const urls: string[] = [];
    const f: FetchFn = async (u) => {
      urls.push(u);
      const q = new URL(u).searchParams;
      const lim = Number(q.get('limit'));
      const after = q.get('after');
      const rows = all
        .filter((t) => (after ? t < Number(after) : true))
        .slice(0, lim)
        .map((t) => [String(t), '1', '2', '0.5', '1.5', '10', '10', '15', '1']);
      return new Response(JSON.stringify({ code: '0', data: rows }));
    };
    const out = await createOkx({ fetchFn: f }).getCandles('BTC-USDT-PERP', '15m', 400, T + 900_000);
    expect(out).toHaveLength(400);
    expect(out.at(-1)?.t).toBe(T);
    expect(out.every((c, i) => i === 0 || c.t > out[i - 1]!.t)).toBe(true);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('after=');
  });

  it('un code distinto de 0 es error http', async () => {
    const k = await kindOf(
      createOkx({ fetchFn: jsonFetch({ code: '51001', msg: 'Instrument ID does not exist', data: [] }), retries: 0 })
        .getCandles('BTC-USDT-PERP', '15m', 5, NOW),
    );
    expect(k).toBe('http');
  });
});

describe('binance: particularidades', () => {
  it('futuros no acepta símbolos SPOT; spot sí acepta PERP como proxy', async () => {
    const f = jsonFetch(binanceBody());
    expect(await kindOf(createBinanceFutures({ fetchFn: f }).getCandles('BTC-USDT-SPOT', '15m', 5, NOW))).toBe('unsupported');
    const out = await createBinanceSpot({ fetchFn: f }).getCandles('BTC-USDT-PERP', '15m', 5, NOW);
    expect(out).toHaveLength(3);
  });

  it('no permite pedir más que el máximo del exchange (nada de recortes silenciosos)', async () => {
    const k = await kindOf(createBinanceSpot({ fetchFn: jsonFetch([]) }).getCandles('BTC-USDT-PERP', '15m', 1000, NOW));
    expect(k).toBe('unsupported');
  });
});
