import { z } from 'zod';
import type { WatchEntry } from '../core/valuation/point';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const entrySchema = z
  .object({
    ticker: z.string().regex(/^[A-Z][A-Z0-9.\-]{0,9}$/),
    name: z.string().min(1).max(80),
    cik: z.string().regex(/^\d{1,10}$/),
    primary: z.enum(['pe', 'ev_ebitda']),
    sharesPerUnit: z.union([
      z.number().positive(),
      z
        .array(z.object({ since: date.optional(), value: z.number().positive() }))
        .min(1)
        .refine((xs) => xs[0]?.since === undefined, 'el primer escalón no lleva "since" (rige desde siempre)')
        .refine((xs) => xs.slice(1).every((x, i) => x.since !== undefined && (i === 0 || x.since > (xs[i]?.since ?? ''))), 'escalones con "since" ascendente'),
    ]),
    riskPremium: z.number().min(0).max(0.2),
  })
  .strict();

export const watchlistSchema = z.object({ stocks: z.array(entrySchema) }).strict();

/** Valida la lista de seguimiento (`config/watchlist.json`). Error explícito con el primer problema. */
export function parseWatchlist(raw: unknown): WatchEntry[] {
  const r = watchlistSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new Error(`lista de seguimiento inválida en ${i?.path.join('.') ?? '?'}: ${i?.message ?? ''}`);
  }
  return r.data.stocks;
}
