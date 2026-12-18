/**
 * Informe a pedido (spec §6.7).
 *
 * Local (lee .dev.vars; no manda nada):
 *   npm run informe -- MSFT                 # muestra las tablas en la terminal y guarda .informes/MSFT.json
 *   npm run informe -- MSFT --out carpeta   # en otra carpeta
 *
 * GitHub Actions (workflow `informe`):
 *   npm run informe -- --ci
 *     Variables: PEDIDO (vacío, cifrado o ticker), STATE_DIR, STATE_KEY, SEC_USER_AGENT, PEDIDO_FILE; TIINGO_KEY y
 *     GROQ_API_KEY opcionales (sin la de Groq, el equipo directivo sale sin trayectoria).
 *     Regenera los informes de TODA la lista más el pedido y deja el resultado del pedido en PEDIDO_FILE (archivo
 *     temporal del runner: no se sube ni se imprime).
 *   npm run informe -- --avisar
 *     Después de subir la rama: manda por Telegram el enlace (fijado al commit COMMIT) o el problema.
 *     Variables: PEDIDO_FILE, COMMIT, WORKER_URL, TELEGRAM_TOKEN, TELEGRAM_CHAT_ID.
 *   npm run informe -- --avisar-falla      (si la corrida falló: aviso genérico)
 *   Los registros son PÚBLICOS: solo conteos, nunca el ticker.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GroqProfiler } from '../src/adapters/ai/groq';
import { SecFundamentals, SecTickers } from '../src/adapters/fundamentals/sec';
import { SecFilings } from '../src/adapters/fundamentals/sec-filings';
import { TiingoPrices } from '../src/adapters/prices/tiingo';
import { YahooPrices, YahooTenYear } from '../src/adapters/prices/yahoo';
import { TreasuryTenYear } from '../src/adapters/rates/treasury';
import { TelegramNotifier } from '../src/adapters/notify/telegram';
import { FileStateStore, readProfiles } from '../src/adapters/state/files';
import type { Sources } from '../src/app/evaluate-all';
import { UnknownTicker, buildInformes } from '../src/app/informe';
import type { PeopleDeps } from '../src/app/people';
import { avisoPedido, type PedidoResult } from '../src/app/informe-aviso';
import { decodePedido } from '../src/app/pedido';
import { parseWatchlist } from '../src/app/watchlist-config';
import { intrinsicLines } from '../src/core/alerts/format';
import { runClock } from '../src/core/alerts/decide';
import { ALERTS_CONFIG, REPORT_CONFIG, VALUATION_CONFIG } from '../src/core/config';
import type { Informe } from '../src/core/report';

const args = process.argv.slice(2);
const ci = args.includes('--ci');

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`falta la variable ${name}`);
  return v.trim();
}

function sources(): Sources {
  const tiingoKey = process.env.TIINGO_KEY?.trim();
  return {
    fundamentals: [new SecFundamentals({ userAgent: required('SEC_USER_AGENT') })],
    prices: [new YahooPrices(), ...(tiingoKey ? [new TiingoPrices({ token: tiingoKey })] : [])],
    rates: [new TreasuryTenYear(), new YahooTenYear()],
  };
}

function peopleDeps(): PeopleDeps {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  return { filings: new SecFilings({ userAgent: required('SEC_USER_AGENT') }), ...(groqKey ? { profiler: new GroqProfiler({ apiKey: groqKey }) } : {}) };
}

/** Conteos del equipo directivo, sin tickers (los registros de Actions son públicos). */
function peopleCounts(informes: readonly Informe[]): string {
  const n = (f: (i: Informe) => boolean) => informes.filter(f).length;
  return `equipo directivo: formularios 4 ${n((i) => i.people?.insiders.ok === true)}/${informes.length}, 8-K ${n((i) => i.people?.leadership.ok === true)}/${informes.length}, trayectoria ${n((i) => i.people?.profile.ok === true)}/${informes.length}`;
}

/** Tablas en texto para la terminal (solo uso local). */
function printInforme(inf: Informe): void {
  const B = (x: number | null) => (x === null ? '—' : (x / 1e9).toFixed(1));
  const P = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(0)}%`);
  const D = (x: number | null) => (x === null ? '—' : x.toFixed(2));
  const ys = inf.tables.years;
  const row = (name: string, f: (r: (typeof ys)[number]) => string) => console.log(name.padEnd(22), ys.map((r) => f(r).padStart(8)).join(''));
  console.log(`\n${inf.ticker} · ${inf.name} · cierre ${inf.asOf}${inf.inList ? '' : ' · fuera de la lista: P/E y prima por defecto'}`);
  const ev = inf.evaluation;
  if (ev?.today) console.log(`Precio USD ${ev.today.price.toFixed(2)} · categoría ${ev.verdict}`);
  else console.log('Sin precio: sin evaluación ni valor intrínseco (las tablas igual).');
  for (const l of intrinsicLines(ev?.intrinsic)) console.log(l.replace(/<[^>]+>/g, ''));
  console.log('\nRESULTADOS (miles de millones USD)');
  row('Ejercicio', (r) => r.end.slice(0, 7));
  row('Ventas', (r) => B(r.income.revenue));
  row('  crecimiento', (r) => P(r.income.revenueGrowth));
  row('EBITDA', (r) => B(r.income.ebitda));
  row('EBIT', (r) => B(r.income.ebit));
  row('  margen EBIT', (r) => P(r.income.ebitMargin));
  row('Intereses', (r) => B(r.income.interestExpense));
  row('Impuestos', (r) => B(r.income.tax));
  row('  tasa', (r) => P(r.income.taxRate));
  row('Ganancia neta', (r) => B(r.income.netIncome));
  row('  margen neto', (r) => P(r.income.netMargin));
  row('Beneficio por acción', (r) => D(r.income.eps));
  row('Acciones diluidas', (r) => B(r.income.dilutedShares));
  console.log('\nRETORNO SOBRE EL CAPITAL INVERTIDO');
  row('NOPAT', (r) => B(r.returns.nopat));
  row('Capital invertido', (r) => B(r.returns.investedCapital));
  row('ROE', (r) => P(r.returns.roe));
  row('ROIC', (r) => P(r.returns.roic));
  row('Tasa de reinversión', (r) => P(r.returns.reinvestmentRate));
  const m = inf.tables.medians;
  console.log(`Medianas: ROE ${P(m.roe)} · ROIC ${P(m.roic)} · reinversión ${P(m.reinvestmentRate)} · crecimiento ${P(m.growth)}`);
  console.log('\nFLUJO DE CAJA LIBRE');
  row('Flujo operativo', (r) => B(r.cashFlow.ocf));
  row('Capex mantenimiento', (r) => B(r.cashFlow.maintenanceCapex));
  row('Capex expansión', (r) => B(r.cashFlow.expansionCapex));
  row('Pagos en acciones', (r) => B(r.cashFlow.sbc));
  row('Var. capital trabajo', (r) => B(r.cashFlow.workingCapitalChange));
  row('Flujo libre', (r) => B(r.cashFlow.fcf));
  row('  por acción', (r) => D(r.cashFlow.fcfPerShare));
  console.log('\n¿DÓNDE FUE EL FLUJO LIBRE? (% del flujo libre)');
  row('Capex expansión', (r) => P(r.allocation.expansionCapex));
  row('Adquisiciones', (r) => P(r.allocation.acquisitions));
  row('Recompras', (r) => P(r.allocation.buybacks));
  row('Deuda neta amortizada', (r) => P(r.allocation.netDebtRepayment));
  row('Dividendos', (r) => P(r.allocation.dividends));
  row('Total', (r) => P(r.allocation.total));
  const pp = inf.people;
  if (pp) {
    console.log('\nEQUIPO DIRECTIVO');
    if (pp.profile.ok) console.log(pp.profile.value.text, `\n(fuentes: ${pp.profile.value.sources.map((s) => s.url).join(' ')})`);
    else console.log(`Trayectoria: no disponible (${pp.profile.reason})`);
    if (pp.insiders.ok) {
      const v = pp.insiders.value;
      const u = (x: number) => `USD ${(x / 1e6).toFixed(2)} M`;
      console.log(`Formularios 4 (${v.filings}): compraron ${u(v.bought.usd)}, vendieron ${u(v.sold.usd)}, con plan ${u(v.plannedSold.usd)}; tienen ${((v.ownedFraction ?? 0) * 100).toFixed(3)} %`);
    } else console.log(`Formularios 4: no disponible (${pp.insiders.reason})`);
    if (pp.leadership.ok) for (const r of pp.leadership.value) console.log(`8-K 5.02 ${r.filed}: ${r.url}`);
    else console.log(`8-K: no disponible (${pp.leadership.reason})`);
  }
  if (inf.dcf) {
    console.log('\nDCF (miles de millones USD)');
    console.log('Año'.padEnd(22), inf.dcf.rows.map((r) => String(r.year).padStart(8)).join(''));
    console.log('Flujo libre'.padEnd(22), inf.dcf.rows.map((r) => B(r.fcf).padStart(8)).join(''));
    console.log('Valor presente'.padEnd(22), inf.dcf.rows.map((r) => B(r.presentValue).padStart(8)).join(''));
    console.log(`Valor terminal ${B(inf.dcf.terminalValue)} (presente ${B(inf.dcf.terminalPresentValue)}) · valor del patrimonio ${B(inf.dcf.equityValue)}`);
  }
}

async function main(): Promise<void> {
  if (args.includes('--avisar-falla')) {
    await new TelegramNotifier(required('TELEGRAM_TOKEN'), required('TELEGRAM_CHAT_ID')).send('⚠️ El informe que pediste falló en GitHub. Revisá la última corrida del workflow "informe".');
    console.log('Aviso de falla enviado por Telegram.');
    return;
  }

  if (args.includes('--avisar')) {
    const pedidoFile = required('PEDIDO_FILE');
    let raw: string;
    try {
      raw = await readFile(pedidoFile, 'utf8');
    } catch {
      console.log('Sin pedido: no hay nada que avisar.');
      return;
    }
    const text = avisoPedido(JSON.parse(raw) as unknown, { workerUrl: required('WORKER_URL'), commit: required('COMMIT') });
    await new TelegramNotifier(required('TELEGRAM_TOKEN'), required('TELEGRAM_CHAT_ID')).send(text);
    console.log('Aviso enviado por Telegram.');
    return;
  }

  const list = parseWatchlist(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', 'watchlist.json'), 'utf8')));
  const asOf = runClock(Date.now(), ALERTS_CONFIG).asOf;
  const directory = new SecTickers({ userAgent: required('SEC_USER_AGENT') });

  if (ci) {
    const store = new FileStateStore(required('STATE_DIR'), required('STATE_KEY'));
    let requested: string | undefined;
    try {
      requested = await decodePedido(process.env.PEDIDO, required('STATE_KEY'));
    } catch {
      throw new Error('pedido inválido');
    }
    const pedidoFile = process.env.PEDIDO_FILE?.trim();
    const record = async (r: PedidoResult) => {
      if (requested && pedidoFile) await writeFile(pedidoFile, JSON.stringify(r));
    };
    const state = await store.load();
    let out;
    try {
      const people = { deps: peopleDeps(), previousProfiles: await readProfiles(join(required('STATE_DIR'), 'informes')) };
      out = await buildInformes(
        { list, ...(requested ? { requested } : {}), wholeList: true, asOf, previous: state?.public.verdicts ?? {}, sources: sources(), directory, people },
        VALUATION_CONFIG,
        REPORT_CONFIG,
      );
    } catch (e) {
      if (e instanceof UnknownTicker && requested) {
        await record({ ticker: requested, status: 'unknown' });
        // sin nombrar el ticker: los registros son públicos
        console.log('La SEC no conoce el ticker pedido (se avisa por Telegram).');
        return;
      }
      throw e;
    }
    await store.saveInformes(out.informes);
    if (requested) {
      const t = requested.replace('.', '-');
      await record({ ticker: t, status: out.informes.some((i) => i.ticker === t) ? 'ok' : 'no_facts' });
    }
    console.log(`OK: ${out.informes.length} informe(s) del cierre del ${asOf}; ${out.withoutPrice.length} sin precio; ${out.failed.length} sin balances; ${peopleCounts(out.informes)}.`);
    return;
  }


  const ticker = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out');
  if (!ticker) throw new Error('uso: npm run informe -- TICKER [--out carpeta]');
  const outDir = args.includes('--out') ? (args[args.indexOf('--out') + 1] ?? '.informes') : '.informes';
  const people = { deps: peopleDeps(), previousProfiles: await readProfiles(outDir) };
  const out = await buildInformes({ list, requested: ticker, wholeList: false, asOf, sources: sources(), directory, people }, VALUATION_CONFIG, REPORT_CONFIG);
  for (const f of out.failed) console.error(`${f.ticker}: ${f.error}`);
  await mkdir(outDir, { recursive: true });
  for (const inf of out.informes) {
    printInforme(inf);
    const path = join(outDir, `${inf.ticker}.json`);
    await writeFile(path, `${JSON.stringify(inf, null, 2)}\n`);
    console.log(`\nGuardado en ${path}`);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'error desconocido');
  process.exit(1);
});
