import { z } from 'zod';
import { dayMs, fromMs } from '../../core/dates';
import type { Close, PriceSeries, Split } from '../../core/valuation/point';
import { ProviderError } from '../../ports/errors';
import type { PricesPort, RatePort } from '../../ports/sources';
import { getJson, type FetchFn } from '../http';

/** Yahoo responde 429 al User-Agent de curl; con uno de navegador, sí (probado el 2026-12-17). */
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const chartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({ currency: z.string().nullable().optional(), gmtoffset: z.number().optional() }),
          timestamp: z.array(z.number()).optional(),
          indicators: z.object({ quote: z.array(z.object({ close: z.array(z.number().nullable()).optional() })) }),
          events: z.object({ splits: z.record(z.string(), z.object({ date: z.number(), numerator: z.number().positive(), denominator: z.number().positive() })).optional() }).optional(),
        }),
      )
      .min(1),
  }),
});

export interface YahooOpts {
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/**
 * Normaliza la API de gráficos de Yahoo. `close` viene ajustado por desdoblamientos y NO por dividendos (el ajustado por
 * dividendos es `adjclose`, que no se usa: spec §4.1). Las fechas se pasan al huso de la bolsa (`gmtoffset`).
 */
export function normalizeChart(raw: unknown, provider = 'yahoo', expectCurrency: string | null = 'USD'): PriceSeries {
  const r = chartSchema.safeParse(raw);
  if (!r.success) throw new ProviderError(provider, 'parse', `gráfico con forma inesperada: ${r.error.issues[0]?.message ?? ''}`);
  const res = r.data.chart.result[0]!;
  if (expectCurrency && res.meta.currency !== expectCurrency) {
    throw new ProviderError(provider, 'unsupported', `moneda ${res.meta.currency ?? 'desconocida'}: solo se aceptan precios en ${expectCurrency}`);
  }
  const off = (res.meta.gmtoffset ?? 0) * 1000;
  const ts = res.timestamp ?? [];
  const closes = res.indicators.quote[0]?.close ?? [];
  if (closes.length !== ts.length) throw new ProviderError(provider, 'parse', 'fechas y cierres de distinto largo');
  const out: Close[] = [];
  ts.forEach((t, i) => {
    const c = closes[i];
    // un día sin cierre (null) no es un dato: se omite, igual que un feriado
    if (c === null || c === undefined) return;
    if (!(c > 0)) throw new ProviderError(provider, 'parse', `cierre no positivo (${c})`);
    const date = fromMs(t * 1000 + off);
    const prev = out[out.length - 1];
    if (prev && prev.date === date) prev.close = c;
    else out.push({ date, close: c });
  });
  out.sort((a, b) => (a.date < b.date ? -1 : 1));
  const splits: Split[] = Object.values(res.events?.splits ?? {})
    .map((s) => ({ date: fromMs(s.date * 1000 + off), ratio: s.numerator / s.denominator }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return { closes: out, splits };
}

const unix = (d: string, endOfDay = false): number => Math.floor(dayMs(d) / 1000) + (endOfDay ? 86_399 : 0);

async function chart(symbol: string, from: string, to: string, opts: YahooOpts): Promise<unknown> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${unix(from)}&period2=${unix(to, true)}&interval=1d&events=split`;
  return getJson('yahoo', url, { headers: { 'user-agent': BROWSER_UA }, timeoutMs: opts.timeoutMs ?? 15_000, ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) });
}

/** Yahoo (no oficial, sin clave): primera fuente de precios. */
export class YahooPrices implements PricesPort {
  readonly name = 'yahoo';
  constructor(private readonly opts: YahooOpts = {}) {}
  async history(ticker: string, from: string, to: string): Promise<PriceSeries> {
    return normalizeChart(await chart(ticker, from, to, this.opts));
  }
}

/** Yahoo `^TNX` (rendimiento del bono a 10 años en %, sin moneda): respaldo de la tasa. */
export class YahooTenYear implements RatePort {
  readonly name = 'yahoo-tnx';
  constructor(private readonly opts: YahooOpts = {}) {}
  async tenYear(asOf: string): Promise<{ date: string; value: number }> {
    const from = fromMs(dayMs(asOf) - 14 * 86_400_000);
    const { closes } = normalizeChart(await chart('^TNX', from, asOf, this.opts), 'yahoo-tnx', null);
    const last = closes.filter((c) => c.date <= asOf).pop();
    if (!last) throw new ProviderError('yahoo-tnx', 'parse', `sin dato del bono hasta ${asOf}`);
    return { date: last.date, value: last.close / 100 };
  }
}
