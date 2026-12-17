/**
 * Fundamentales para la valuación de acciones. Corre AFUERA del Worker (GitHub Actions o tu máquina): baja los balances
 * de la SEC (varios MB por empresa) y la historia de precios, arma una ficha compacta por acción y, con `push`, se la sube
 * al Worker. El Worker después solo baja el precio de cada día.
 *
 *   SEC_USER_AGENT="Nombre email@dominio" npm run valuation -- report [KO YPF]   # informe en la terminal, no sube nada
 *   SEC_USER_AGENT=… VALUATION_URL=https://<worker> VALUATION_TOKEN=… npm run valuation -- push
 *
 * La lista de acciones está en config/valuation.json.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { fetchCompanyFacts } from '../src/adapters/fundamentals/sec';
import { fetchQuote, fetchTenYearYield } from '../src/adapters/quotes/yahoo';
import { DEFAULT_VALUATION } from '../src/core/config';
import { evaluate } from '../src/core/valuation/evaluate';
import { buildSnapshot, type ValuationSnapshot, type WatchEntry } from '../src/core/valuation/snapshot';
import { MAX_STOCKS, snapshotsPayload } from '../src/ports/valuation';

const watchSchema = z.object({
  stocks: z
    .array(
      z.object({
        ticker: z.string().regex(/^[A-Z0-9.\-]{1,12}$/),
        name: z.string().min(1).max(80),
        cik: z.string().regex(/^\d{1,10}$/),
        primary: z.enum(['pe', 'ev_ebitda']),
        sharesPerUnit: z.number().positive(),
        riskPremium: z.number().min(0).max(0.5),
      }),
    )
    .min(1)
    .max(MAX_STOCKS),
});

function loadWatchlist(): WatchEntry[] {
  const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', 'valuation.json'), 'utf8'));
  const r = watchSchema.safeParse(raw);
  if (!r.success) throw new Error(`config/valuation.json inválido: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data.stocks;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function build(entries: WatchEntry[], userAgent: string): Promise<{ snaps: ValuationSnapshot[]; errors: string[] }> {
  const snaps: ValuationSnapshot[] = [];
  const errors: string[] = [];
  for (const e of entries) {
    try {
      // La SEC pide no superar 10 pedidos por segundo: vamos de a uno con pausa.
      const { facts } = await fetchCompanyFacts(e.cik, { userAgent });
      const q = await fetchQuote(e.ticker, '11y');
      snaps.push(buildSnapshot(e, facts, q.closes, DEFAULT_VALUATION, Date.now()));
      console.error(`  ✓ ${e.ticker}`);
    } catch (err) {
      errors.push(`${e.ticker}: ${err instanceof Error ? err.message : 'error'}`);
      console.error(`  ✗ ${e.ticker}: ${err instanceof Error ? err.message : 'error'}`);
    }
    await sleep(300);
  }
  return { snaps, errors };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable ${name}`);
  return v;
}

const f1 = (x: number | null) => (x === null ? 'n/d' : x.toFixed(1));
const bn = (x: number | null) => (x === null ? 'n/d' : `${(x / 1e9).toFixed(2)} mil M`);

async function report(only: string[]): Promise<void> {
  const ua = requireEnv('SEC_USER_AGENT');
  const all = loadWatchlist();
  const entries = only.length ? all.filter((e) => only.includes(e.ticker)) : all;
  if (entries.length === 0) throw new Error(`Ninguno de ${only.join(', ')} está en config/valuation.json`);
  const { snaps, errors } = await build(entries, ua);
  const rf = await fetchTenYearYield().catch(() => null);
  console.log(`Bono EE.UU. 10 años: ${rf === null ? 'n/d' : `${(rf * 100).toFixed(2)} %`}\n`);
  for (const s of snaps) {
    const q = await fetchQuote(s.ticker, '5d');
    const e = evaluate(s, q.price, rf, undefined, DEFAULT_VALUATION, Date.now());
    const m = e.multiples;
    console.log(`${s.ticker} · ${s.name} · USD ${q.price.toFixed(2)} · ${e.verdict.toUpperCase()}${e.reason ? ` (${e.reason})` : ''}`);
    console.log(`  datos al ${s.periodEnd} (${s.basis === 'ttm' ? 'últimos 12 meses' : 'último año'}) · ganancia ${bn(s.netIncome)} · EBITDA ${bn(s.ebitda)} · flujo libre ${bn(s.fcf)} · deuda ${bn(s.debt)} · caja ${bn(s.cash)} · acciones ${(s.shares / 1e6).toFixed(0)} M`);
    console.log(`  capitalización ${bn(m.marketCap)} · EV ${bn(m.ev)} · P/E ${f1(m.pe)} · EV/EBITDA ${f1(m.evEbitda)} · P/B ${f1(m.pb)} · flujo libre ${m.fcfYield === null ? 'n/d' : `${(m.fcfYield * 100).toFixed(1)} %`}`);
    console.log(`  ${e.primary === 'pe' ? 'P/E' : 'EV/EBITDA'} actual ${f1(e.current)} · mediana ${f1(e.median)} · percentil ${e.percentile === null ? 'n/d' : `${Math.round(e.percentile * 100)} %`} (n=${e.historyN})${e.impliedGrowth !== null ? ` · crecimiento implícito ${(e.impliedGrowth * 100).toFixed(1)} %/año` : ''}`);
    console.log(`  historia: ${s.history.map((h) => `${h.year}: P/E ${f1(h.pe)} EV/EBITDA ${f1(h.evEbitda)}`).join(' | ')}`);
    for (const fl of e.flags) console.log(`  ⚠ ${fl}`);
    console.log('');
  }
  for (const er of errors) console.log(`✗ ${er}`);
}

async function push(): Promise<void> {
  const ua = requireEnv('SEC_USER_AGENT');
  const url = requireEnv('VALUATION_URL').replace(/\/+$/, '');
  const token = requireEnv('VALUATION_TOKEN');
  const { snaps, errors } = await build(loadWatchlist(), ua);
  if (errors.length) {
    // Subir una lista incompleta BORRARÍA las acciones que fallaron: mejor no subir nada y que la próxima corrida reintente.
    throw new Error(`No se sube nada: fallaron ${errors.length} acciones (${errors.join('; ')})`);
  }
  const body = snapshotsPayload.parse(snaps);
  const res = await fetch(`${url}/valuation/snapshots`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`El Worker respondió HTTP ${res.status}: ${text.slice(0, 200)}`);
  console.log(`Subidas ${snaps.length} fichas: ${snaps.map((s) => s.ticker).join(', ')}`);
}

const [cmd, ...args] = process.argv.slice(2);
const run = cmd === 'push' ? push() : cmd === 'report' ? report(args) : Promise.reject(new Error('uso: npm run valuation -- report [TICKER…] | push'));
run.catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
