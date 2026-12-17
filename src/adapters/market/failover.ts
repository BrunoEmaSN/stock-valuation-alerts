import type { Candle, Tf } from '../../core/types';
import { ProviderError, type MarketDataPort } from '../../ports/market';

export class AllProvidersFailedError extends Error {
  constructor(readonly errors: ProviderError[]) {
    super(`Todos los proveedores fallaron: ${errors.map((e) => e.message).join(' | ')}`);
    this.name = 'AllProvidersFailedError';
  }
}

/** Prueba los proveedores en orden y devuelve el primero que responde. */
export class FailoverMarketData implements MarketDataPort {
  readonly name = 'failover';
  lastUsed: string | undefined;

  constructor(private readonly providers: MarketDataPort[]) {
    if (providers.length === 0) throw new Error('FailoverMarketData necesita al menos un proveedor');
  }

  async getCandles(symbol: string, tf: Tf, limit: number, now: number): Promise<Candle[]> {
    const errors: ProviderError[] = [];
    for (const p of this.providers) {
      try {
        const candles = await p.getCandles(symbol, tf, limit, now);
        this.lastUsed = p.name;
        return candles;
      } catch (e) {
        errors.push(
          e instanceof ProviderError
            ? e
            : new ProviderError(p.name, 'network', e instanceof Error ? e.message : String(e)),
        );
      }
    }
    throw new AllProvidersFailedError(errors);
  }
}
