import { describe, expect, it } from 'vitest';
import { AllProvidersFailedError, FailoverMarketData } from '../src/adapters/market/failover';
import { createMarketData } from '../src/adapters/market';
import { ProviderError, type MarketDataPort } from '../src/ports/market';
import { NOW, closedCanonical } from './helpers';

const ok = (name: string): MarketDataPort => ({ name, getCandles: async () => closedCanonical });
const bad = (name: string, kind: 'geo_blocked' | 'network' = 'geo_blocked'): MarketDataPort => ({
  name,
  getCandles: async () => {
    throw new ProviderError(name, kind, 'x', 451);
  },
});

describe('FailoverMarketData', () => {
  it('usa el primero que responde y recuerda cuál fue', async () => {
    const f = new FailoverMarketData([bad('a'), ok('b'), ok('c')]);
    expect(await f.getCandles('BTC-USDT-PERP', '15m', 3, NOW)).toEqual(closedCanonical);
    expect(f.lastUsed).toBe('b');
  });

  it('si todos fallan, junta los errores', async () => {
    const f = new FailoverMarketData([bad('a'), bad('b', 'network')]);
    const err = await f.getCandles('BTC-USDT-PERP', '15m', 3, NOW).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect((err as AllProvidersFailedError).errors.map((e) => e.provider)).toEqual(['a', 'b']);
  });

  it('createMarketData valida nombres y respeta el orden', () => {
    expect(() => createMarketData('okx,inexistente')).toThrow(/desconocido/);
    expect(() => createMarketData('  ')).toThrow(/vacío/);
    expect(createMarketData('bybit,okx')).toBeInstanceOf(FailoverMarketData);
  });
});
