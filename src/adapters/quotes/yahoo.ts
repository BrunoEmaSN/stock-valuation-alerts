import { z } from 'zod';
import type { PricePoint } from '../../core/valuation/snapshot';
import { ProviderError } from '../../ports/market';
import { getJson, type HttpOpts } from '../market/http';

const NAME = 'yahoo';

/**
 * Cotizaciones de Yahoo Finance (API de gráficos). OJO: no es una API oficial ni documentada; puede cambiar o bloquear sin
 * aviso. Por eso está aislada acá y el resto del sistema solo ve `PricePoint`. Los cierres vienen ajustados por
 * desdoblamientos pero no por dividendos.
 */
const chart = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({ regularMarketPrice: z.number(), regularMarketTime: z.number(), currency: z.string().optional() }),
          timestamp: z.array(z.number()).optional(),
          indicators: z.object({ quote: z.array(z.object({ close: z.array(z.number().nullable()).optional() })) }),
        }),
      )
      .nullable(),
    error: z.unknown().nullable().optional(),
  }),
});

export interface Quote {
  /** último precio (en el horario de mercado puede no ser un cierre) */
  price: number;
  /** ms UTC del último precio */
  time: number;
  currency?: string;
  /** cierres diarios ascendentes (sin nulos) */
  closes: PricePoint[];
}

export function parseChart(json: unknown): Quote {
  const r = chart.safeParse(json);
  if (!r.success) throw new ProviderError(NAME, 'parse', 'chart: forma de respuesta inesperada');
  const res = r.data.chart.result?.[0];
  if (!res) throw new ProviderError(NAME, 'http', 'chart: sin resultados (¿ticker inexistente?)');
  const ts = res.timestamp ?? [];
  const cl = res.indicators.quote[0]?.close ?? [];
  const closes: PricePoint[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = cl[i];
    if (c !== null && c !== undefined && Number.isFinite(c) && c > 0) closes.push({ t: (ts[i] as number) * 1000, close: c });
  }
  closes.sort((a, b) => a.t - b.t);
  const price = res.meta.regularMarketPrice;
  if (!(price > 0)) throw new ProviderError(NAME, 'parse', 'chart: precio inválido');
  return { price, time: res.meta.regularMarketTime * 1000, ...(res.meta.currency ? { currency: res.meta.currency } : {}), closes };
}

export interface YahooOpts extends HttpOpts {
  baseUrl?: string;
}

/** `range`: 5d para el precio de hoy, 11y para la historia. Tickers como KO, YPF o ^TNX (rendimiento del bono a 10 años, en %). */
export async function fetchQuote(ticker: string, range: '5d' | '11y', opts: YahooOpts = {}): Promise<Quote> {
  if (!/^\^?[A-Z0-9.\-]{1,12}$/.test(ticker)) throw new ProviderError(NAME, 'unsupported', `ticker inválido: ${ticker}`);
  const base = opts.baseUrl ?? 'https://query1.finance.yahoo.com';
  const url = `${base}/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d`;
  // Sin un User-Agent de navegador Yahoo responde 429.
  return parseChart(await getJson(NAME, url, { timeoutMs: 10_000, ...opts, headers: { 'user-agent': 'Mozilla/5.0', ...opts.headers } }));
}

/** Rendimiento del bono del Tesoro de EE.UU. a 10 años, en fracción (4.97 % -> 0.0497). */
export async function fetchTenYearYield(opts: YahooOpts = {}): Promise<number> {
  const q = await fetchQuote('^TNX', '5d', opts);
  if (!(q.price > 0 && q.price < 30)) throw new ProviderError(NAME, 'parse', `rendimiento a 10 años fuera de rango: ${q.price}`);
  return q.price / 100;
}
