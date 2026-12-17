import { describe, expect, it } from 'vitest';
import { formatTrend, trendNow } from '../src/app/trend';
import { DEFAULT_CONFIG } from '../src/core/config';
import type { Candle } from '../src/core/types';
import { ProviderError, type MarketDataPort } from '../src/ports/market';
import { DAY } from './series';

const D0 = Math.floor(1_700_000_000_000 / DAY) * DAY;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: D0 + i * DAY, o, h, l, c, v: 1 });
const flat = (n: number): Candle[] => Array.from({ length: n }, (_, i) => k(i, 200, 201, 199, 200));
// "ahora" = 6 h después de abrir la vela n; la última cerrada es la n-1
const nowFor = (n: number) => D0 + n * DAY + 6 * 3_600_000;
const base = { cfg: DEFAULT_CONFIG, riskAmount: 100 };

describe('informe de tendencia', () => {
  it('con ruptura: muestra lado, stop, 1R y tamaño', () => {
    const c = [...flat(90), k(90, 201, 206, 201, 205)];
    const txt = formatTrend({ ...base, now: nowFor(91), symbols: [{ symbol: 'BTC-USDT-PERP', candles: c }] });
    expect(txt).toContain('BTC   LONG');
    expect(txt).toContain('rompió el canal de 55 días (201.00)');
    expect(txt).toMatch(/stop .* · 1R = .* · con 100 USDT de riesgo: tamaño/);
  });

  it('sin ruptura: dice "ninguna" y da los niveles de mañana y de salida', () => {
    const txt = formatTrend({ ...base, now: nowFor(90), symbols: [{ symbol: 'ETH-USDT-PERP', candles: flat(90) }] });
    expect(txt).toContain('SEÑALES NUEVAS: ninguna');
    expect(txt).toContain('long si cierra > 201.00');
    expect(txt).toContain('short si < 199.00');
    expect(txt).toContain('salís con un cierre < 199.00');
  });

  it('datos desactualizados: no evalúa ni inventa una señal con velas viejas', () => {
    const c = [...flat(90), k(90, 201, 206, 201, 205)];
    const txt = formatTrend({ ...base, now: nowFor(95), symbols: [{ symbol: 'SOL-USDT-PERP', candles: c }] });
    expect(txt).toContain('datos desactualizados');
    expect(txt).not.toContain('LONG');
  });

  it('un símbolo con error no tapa a los demás', () => {
    const txt = formatTrend({ ...base, now: nowFor(90), symbols: [{ symbol: 'XRP-USDT-PERP', error: 'rate_limited' }, { symbol: 'BNB-USDT-PERP', candles: flat(90) }] });
    expect(txt).toContain('XRP   sin datos: rate_limited');
    expect(txt).toContain('BNB   cierre');
  });

  it('es determinista: mismo input, mismo texto', () => {
    const i = { ...base, now: nowFor(90), symbols: [{ symbol: 'BTC-USDT-PERP', candles: flat(90) }] };
    expect(formatTrend(i)).toBe(formatTrend(i));
  });

  it('trendNow: un fallo del proveedor en un símbolo queda en PROBLEMAS y el otro se evalúa', async () => {
    const provider: MarketDataPort = {
      name: 'fake',
      getCandles: async (symbol) => {
        if (symbol.startsWith('BAD')) throw new ProviderError('fake', 'rate_limited', 'x');
        return flat(90);
      },
    } as MarketDataPort;
    const txt = await trendNow({ ...base, provider, symbols: ['BAD-USDT-PERP', 'ETH-USDT-PERP'], now: nowFor(90) });
    expect(txt).toContain('BAD   sin datos: rate_limited');
    expect(txt).toContain('ETH   cierre');
  });
});
