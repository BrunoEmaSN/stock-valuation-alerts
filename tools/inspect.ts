/**
 * Muestra qué "ve" el sistema ahora mismo con datos REALES: dirección, zonas y disparador.
 * Pensado para compararlo a ojo con el gráfico (TradingView, etc.).
 *
 *   npm run inspect
 *   npm run inspect -- ETH-USDT-PERP
 *   npm run inspect -- --provider okx
 *   npm run inspect -- --set zone.swingAtrMult=2 --set trigger.wickRatio=0.5
 */
import { parseArgs } from 'node:util';
import { createProvider } from '../src/adapters/market';
import { applyOverrides, inspectNow } from '../src/app/inspect';
import { DEFAULT_CONFIG } from '../src/core/config';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    provider: { type: 'string', default: 'bybit' },
    set: { type: 'string', multiple: true, default: [] },
  },
});

try {
  const cfg = applyOverrides(DEFAULT_CONFIG, values.set ?? []);
  const provider = createProvider(values.provider ?? 'bybit');
  const symbol = positionals[0] ?? 'BTC-USDT-PERP';
  console.log(await inspectNow({ provider, symbol, now: Date.now(), cfg }));
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
