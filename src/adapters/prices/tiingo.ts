import { z } from 'zod';
import type { Close, PriceSeries, Split } from '../../core/valuation/point';
import { ProviderError } from '../../ports/errors';
import type { PricesPort } from '../../ports/sources';
import { getJson, type FetchFn } from '../http';

const rowsSchema = z.array(
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
    close: z.number().positive(),
    splitFactor: z.number().positive(),
  }),
);

/**
 * Normaliza los precios diarios de Tiingo. `close` es el cierre SIN ajustar y `splitFactor` (≠ 1) marca el día de un
 * desdoblamiento: se lleva todo a la base de unidades actual (cierre / desdoblamientos posteriores). El ajustado de
 * Tiingo (`adjClose`) incluye dividendos y no se usa.
 */
export function normalizeTiingo(raw: unknown): PriceSeries {
  const r = rowsSchema.safeParse(raw);
  if (!r.success) throw new ProviderError('tiingo', 'parse', `precios con forma inesperada: ${r.error.issues[0]?.message ?? ''}`);
  const rows = [...r.data].sort((a, b) => (a.date < b.date ? -1 : 1));
  const splits: Split[] = rows.filter((x) => x.splitFactor !== 1).map((x) => ({ date: x.date.slice(0, 10), ratio: x.splitFactor }));
  const closes: Close[] = [];
  let factor = splits.reduce((f, s) => f * s.ratio, 1);
  for (const x of rows) {
    const date = x.date.slice(0, 10);
    // el día del desdoblamiento el cierre ya está en la base nueva
    if (x.splitFactor !== 1) factor /= x.splitFactor;
    closes.push({ date, close: x.close / factor });
  }
  return { closes, splits };
}

export interface TiingoOpts {
  token: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/** Tiingo (clave gratuita, secreto `TIINGO_KEY`): respaldo de precios. Sin probar contra la API real. */
export class TiingoPrices implements PricesPort {
  readonly name = 'tiingo';
  constructor(private readonly opts: TiingoOpts) {}
  async history(ticker: string, from: string, to: string): Promise<PriceSeries> {
    const url = `https://api.tiingo.com/tiingo/daily/${encodeURIComponent(ticker.toLowerCase())}/prices?startDate=${from}&endDate=${to}`;
    const raw = await getJson('tiingo', url, {
      headers: { authorization: `Token ${this.opts.token.trim()}` },
      timeoutMs: this.opts.timeoutMs ?? 15_000,
      ...(this.opts.fetchFn ? { fetchFn: this.opts.fetchFn } : {}),
    });
    return normalizeTiingo(raw);
  }
}
