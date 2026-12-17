import type { MarketDataPort } from '../../ports/market';
import { createBinanceFutures, createBinanceSpot } from './binance';
import { createBybit } from './bybit';
import { FailoverMarketData } from './failover';
import type { HttpOpts } from './http';
import { createOkx } from './okx';

export const PROVIDER_NAMES = ['okx', 'bybit', 'binance-futures', 'binance-spot'] as const;

export function createProvider(name: string, opts: HttpOpts = {}): MarketDataPort {
  switch (name) {
    case 'okx':
      return createOkx(opts);
    case 'bybit':
      return createBybit(opts);
    case 'binance-futures':
      return createBinanceFutures(opts);
    case 'binance-spot':
      return createBinanceSpot(opts);
    default:
      throw new Error(`Proveedor desconocido: "${name}". Válidos: ${PROVIDER_NAMES.join(', ')}`);
  }
}

/** "okx,bybit,binance-spot" -> proveedor con respaldo, en ese orden de prioridad. */
export function createMarketData(csv: string, opts: HttpOpts = {}): FailoverMarketData {
  const names = csv.split(',').map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) throw new Error('DATA_PROVIDERS está vacío');
  return new FailoverMarketData(names.map((n) => createProvider(n, opts)));
}
