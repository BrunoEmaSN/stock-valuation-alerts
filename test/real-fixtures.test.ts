import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProvider } from '../src/adapters/market';
import type { FetchFn } from '../src/adapters/market/http';
import type { Tf } from '../src/core/types';
import { TF_MS } from '../src/core/types';

// Corre solo si grabaste fixtures reales con `npm run record`.
const dir = join(__dirname, 'fixtures', 'real');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];

describe.skipIf(files.length === 0)('contrato contra respuestas reales grabadas', () => {
  it.each(files)('%s', async (file) => {
    const rec = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
      now: number; symbol: string; tf: Tf; limit: number; expectedCount: number;
      calls: Array<{ status: number; body: string }>;
    };
    const provider = file.replace(/-(15m|1h|1d)\.json$/, '');
    let i = 0;
    const replay: FetchFn = async () => {
      const c = rec.calls[i++];
      if (!c) throw new Error('el adaptador hizo más llamadas que las grabadas');
      return new Response(c.body, { status: c.status });
    };
    const out = await createProvider(provider, { fetchFn: replay, retries: 0 }).getCandles(rec.symbol, rec.tf, rec.limit, rec.now);
    expect(out).toHaveLength(rec.expectedCount);
    expect(out.length).toBeGreaterThan(0);
    for (let k = 1; k < out.length; k++) {
      expect(out[k]!.t - out[k - 1]!.t).toBe(TF_MS[rec.tf]); // sin huecos ni duplicados
    }
    const last = out.at(-1)!;
    expect(last.t + TF_MS[rec.tf]).toBeLessThanOrEqual(rec.now); // todas cerradas
  });
});
