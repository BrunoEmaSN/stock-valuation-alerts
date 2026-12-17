/**
 * Graba respuestas REALES de cada exchange en test/fixtures/real/ para que los
 * tests de contrato corran contra datos verdaderos y no solo contra los armados a mano.
 *
 *   npm run record
 *
 * Correlo desde tu máquina (necesita salida a internet). Si algún exchange te bloquea
 * desde tu IP, ese archivo simplemente no se genera.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_NAMES, createProvider } from '../src/adapters/market';
import type { FetchFn } from '../src/adapters/market/http';
import type { Tf } from '../src/core/types';

const SYMBOL = 'BTC-USDT-PERP';
const TFS: Array<{ tf: Tf; limit: number }> = [
  { tf: '15m', limit: 50 },
  { tf: '1d', limit: 5 },
];
const outDir = join(import.meta.dirname, '..', 'test', 'fixtures', 'real');
mkdirSync(outDir, { recursive: true });

for (const name of PROVIDER_NAMES) {
  for (const { tf, limit } of TFS) {
    const calls: Array<{ url: string; status: number; body: string }> = [];
    const recFetch: FetchFn = async (url, init) => {
      const res = await fetch(url, init);
      calls.push({ url, status: res.status, body: await res.clone().text() });
      return res;
    };
    const now = Date.now();
    try {
      const candles = await createProvider(name, { fetchFn: recFetch }).getCandles(SYMBOL, tf, limit, now);
      writeFileSync(
        join(outDir, `${name}-${tf}.json`),
        JSON.stringify({ now, symbol: SYMBOL, tf, limit, expectedCount: candles.length, calls }, null, 2),
      );
      console.log(`✅ ${name} ${tf}: ${candles.length} velas grabadas`);
    } catch (e) {
      console.log(`❌ ${name} ${tf}: ${e instanceof Error ? e.message : e}`);
    }
  }
}
