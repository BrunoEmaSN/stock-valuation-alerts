/**
 * Señales de tendencia diaria con datos REALES de ahora mismo.
 *
 *   npm run trend
 *   npm run trend -- BTC-USDT-PERP ETH-USDT-PERP
 *   npm run trend -- --risk 50 --long-only
 *   npm run trend -- --set trend.entryPeriod=20 --set trend.exitPeriod=10
 */
import { parseArgs } from 'node:util';
import { createProvider } from '../src/adapters/market';
import { applyOverrides } from '../src/app/inspect';
import { trendNow } from '../src/app/trend';
import { DEFAULT_CONFIG } from '../src/core/config';

const SYMBOLS = ['BTC-USDT-PERP', 'ETH-USDT-PERP', 'SOL-USDT-PERP', 'XRP-USDT-PERP', 'DOGE-USDT-PERP', 'BNB-USDT-PERP'];

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    provider: { type: 'string', default: 'bybit' },
    risk: { type: 'string', default: '100' },
    'long-only': { type: 'boolean', default: false },
    set: { type: 'string', multiple: true, default: [] },
  },
});

try {
  const sets = [...(values.set ?? []), ...(values['long-only'] ? ['trend.longOnly=true'] : [])];
  const cfg = applyOverrides(DEFAULT_CONFIG, sets);
  const risk = Number(values.risk);
  if (!Number.isFinite(risk) || risk <= 0) throw new Error(`--risk inválido: "${values.risk}"`);
  const provider = createProvider(values.provider ?? 'bybit');
  console.log(await trendNow({ provider, symbols: positionals.length ? positionals : SYMBOLS, now: Date.now(), cfg, riskAmount: risk }));
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
