/**
 * Validación de la tendencia diaria con muchos símbolos (vivos y dados de baja) y funding.
 * Las reglas de decisión están FIJADAS en docs/protocolo-validacion.md (y en `PROTOCOL_CRITERIA`): no se tocan después de ver resultados.
 *
 *   npm run validate -- universe --online   # baja la lista de contratos de Bybit (vivos y dados de baja) y la congela
 *   npm run validate -- download            # baja velas diarias de los elegibles y funding de los que operan (reanudable)
 *   npm run validate -- run                 # informe con los datos congelados (sin red)
 */
import { parseArgs } from 'node:util';
import type { InstrumentInfo } from '../src/adapters/market/history';
import { DEFAULT_BACKTEST } from '../src/core/backtest/engine';
import { DEFAULT_CONFIG, type RulesConfig } from '../src/core/config';
import { lifeDaysIn } from '../src/core/research/universe';
import {
  PROTOCOL_CRITERIA,
  dist,
  evaluateCriteria,
  netWithFunding,
  runValidation,
  verdict,
  type CriteriaResult,
  type SymbolRun,
  type ValTrade,
  type ValidationOpts,
} from '../src/core/research/validation';
import type { Candle } from '../src/core/types';
import { history } from './lib/history-cache';
import { funding, instruments, readMeta, writeMeta } from './lib/validation-cache';

const DAY = 86_400_000;
const D = (s: string) => Date.parse(`${s}T00:00:00Z`);
const STUDY_FROM = D('2021-01-01');
/** Primera vela en la que se puede decidir: 80 velas de calentamiento (protocolo). */
const FIRST_TRADE = D('2021-04-01');
const MIN_LIFE_DAYS = 200;
const GATE = { usd: 20_000_000, days: 30 };
/** Símbolos "vistos": su comportamiento 2022-2026 ya se analizó (no es evidencia nueva). */
const SEEN = new Set(['BTC-USDT-PERP', 'ETH-USDT-PERP', 'SOL-USDT-PERP', 'XRP-USDT-PERP', 'DOGE-USDT-PERP', 'BNB-USDT-PERP']);

const { positionals, values } = parseArgs({ allowPositionals: true, options: { online: { type: 'boolean', default: false } } });
const cmd = positionals[0];

const f = (x: number, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(d)}` : '  n/d');
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)}%` : 'n/d');
const cfgWith = (t: Partial<RulesConfig['trend']>): RulesConfig => ({ ...DEFAULT_CONFIG, trend: { ...DEFAULT_CONFIG.trend, ...t } });

const eligible = (all: InstrumentInfo[], cutoff: number) => all.filter((i) => lifeDaysIn(i, STUDY_FROM, cutoff) >= MIN_LIFE_DAYS);

async function universe(): Promise<void> {
  const all = await instruments(values.online ?? false);
  const cutoff = Math.floor(Date.now() / DAY) * DAY;
  const el = eligible(all, readMeta()?.cutoff ?? cutoff);
  const by = (xs: InstrumentInfo[]) => ({ vivos: xs.filter((x) => x.status === 'Trading').length, muertos: xs.filter((x) => x.status === 'Closed').length });
  console.log(`Perpetuos USDT que Bybit listó: ${all.length}`, by(all));
  console.log(`Con ≥ ${MIN_LIFE_DAYS} días de vida en 2021-01 → hoy (elegibles): ${el.length}`, by(el));
  const seen = el.filter((x) => SEEN.has(x.symbol)).length;
  console.log(`  de los cuales vistos: ${seen}; muestra fresca (candidatos): ${el.length - seen}`);
}

async function download(): Promise<void> {
  const all = await instruments(false);
  const cutoff = readMeta()?.cutoff ?? Math.floor(Date.now() / DAY) * DAY;
  writeMeta({ cutoff });
  const el = eligible(all, cutoff);
  console.error(`Corte de datos: ${new Date(cutoff).toISOString().slice(0, 10)} · elegibles: ${el.length}`);
  const failures: string[] = [];
  const runs: SymbolRun[] = [];
  let k = 0;
  for (const ins of el) {
    k++;
    try {
      const toMs = ins.status === 'Closed' ? ins.deliveryMs : cutoff;
      const candles = await history(ins.symbol, '1d', STUDY_FROM, cutoff, { toMs, offline: false });
      runs.push({ symbol: ins.symbol, status: ins.status, deliveryMs: ins.deliveryMs, candles });
    } catch (e) {
      failures.push(`${ins.symbol}: ${e instanceof Error ? e.message : 'error'}`);
    }
    if (k % 25 === 0) console.error(`  velas: ${k}/${el.length}`);
  }
  // Funding solo de los símbolos que operan con la compuerta MÁS floja que se usa en diagnósticos (5 M) y con las dos variantes.
  const loose = { fromT: FIRST_TRADE, gateUsd: 5_000_000, gateDays: GATE.days };
  const need = new Set<string>();
  for (const cfg of [DEFAULT_CONFIG, cfgWith({ entryPeriod: 20, exitPeriod: 10 }), cfgWith({ longOnly: true })]) {
    for (const t of runValidation(runs, { ...loose, cfg })) need.add(t.symbol);
  }
  console.error(`Símbolos con operaciones (a 5 M): ${need.size}. Bajando funding…`);
  // Cada símbolo necesita ~30 pedidos (200 eventos por página, 3 por día): se baja con 6 hilos en paralelo y 100 ms de pausa por hilo
  // (≈ 60 pedidos/s, muy por debajo del límite público de Bybit); si igual responde "demasiados pedidos", el adaptador espera y reintenta.
  const todo = runs.filter((x) => need.has(x.symbol));
  let next = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const r = todo[next++];
      if (!r) return;
      const ins = all.find((x) => x.symbol === r.symbol) as InstrumentInfo;
      try {
        await funding(r.symbol, STUDY_FROM, ins.status === 'Closed' ? ins.deliveryMs : cutoff, false, 100);
      } catch (e) {
        failures.push(`${r.symbol} (funding): ${e instanceof Error ? e.message : 'error'}`);
      }
      if (++done % 10 === 0) console.error(`  funding: ${done}/${todo.length}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`Listo. Velas OK: ${runs.length}/${el.length}. Fallos: ${failures.length}`);
  for (const x of failures.slice(0, 40)) console.log(`  - ${x}`);
}

async function loadRuns(): Promise<{ runs: SymbolRun[]; cutoff: number; missing: string[] }> {
  const meta = readMeta();
  if (!meta) throw new Error('No hay datos congelados: corré `npm run validate -- download`');
  const all = await instruments(false);
  const runs: SymbolRun[] = [];
  const missing: string[] = [];
  for (const ins of eligible(all, meta.cutoff)) {
    let candles: Candle[];
    try {
      candles = await history(ins.symbol, '1d', STUDY_FROM, meta.cutoff, { offline: true, toMs: ins.status === 'Closed' ? ins.deliveryMs : meta.cutoff });
    } catch {
      missing.push(ins.symbol);
      continue;
    }
    const events = await funding(ins.symbol, STUDY_FROM, ins.status === 'Closed' ? ins.deliveryMs : meta.cutoff, true);
    runs.push({ symbol: ins.symbol, status: ins.status, deliveryMs: ins.deliveryMs, candles, ...(events ? { funding: events } : {}) });
  }
  return { runs, cutoff: meta.cutoff, missing };
}

const line = (label: string, xs: number[]) => {
  const d = dist(xs);
  return `  ${label.padEnd(30)} n=${String(d.n).padStart(5)}  media ${f(d.mean)}  mediana ${f(d.median)}  aciertos ${pct(d.winRate)}  total ${f(d.total, 0)}R  sin el 1% mejor ${f(d.meanWithoutTop1pct)}`;
};

function printCriteria(r: CriteriaResult): void {
  const mark = (b: boolean) => (b ? '✔ cumple' : '✘ NO cumple');
  console.log(`  [${r.mode === 'excluir' ? 'sin cobertura de funding: EXCLUIDAS' : 'sin cobertura de funding: funding 0'}]`);
  console.log(`    S1 media neta con funding > 0 y límite inferior del IC95% (bootstrap por símbolo) > 0: ${mark(r.s1.pass)}`);
  console.log(`       media ${f(r.s1.ci.mean, 3)}R  IC95% [${f(r.s1.ci.lo, 3)}, ${f(r.s1.ci.hi, 3)}]  n=${r.s1.ci.n}  P(media<=0)=${(r.s1.ci.pLe0 * 100).toFixed(1)}%`);
  console.log(`    S2 ≥ 50% de los símbolos (≥5 operaciones) con R total > 0: ${mark(r.s2.pass)}   (${r.s2.positive}/${r.s2.symbols} = ${pct(r.s2.share)})`);
  console.log(`    S3 ≥ 3 de 5 años (2021-2025) con media > 0: ${mark(r.s3.pass)}   ` + Object.entries(r.s3.years).map(([y, v]) => `${y}: ${f(v.mean)} (n=${v.n})`).join(' · '));
}

async function run(): Promise<void> {
  const { runs, cutoff, missing } = await loadRuns();
  const base: ValidationOpts = { fromT: FIRST_TRADE, cfg: DEFAULT_CONFIG, gateUsd: GATE.usd, gateDays: GATE.days };
  const trades = runValidation(runs, base);
  const fresh = trades.filter((t) => !SEEN.has(t.symbol));
  const seen = trades.filter((t) => SEEN.has(t.symbol));
  const nf = (xs: ValTrade[]) => xs.map((t) => netWithFunding(t, 'excluir')).filter(Number.isFinite);
  const symbolsWith = (xs: ValTrade[]) => new Set(xs.map((t) => t.symbol)).size;

  console.log('=== VALIDACIÓN DE LA TENDENCIA DIARIA (protocolo: docs/protocolo-validacion.md) ===');
  console.log(`Corte de datos: ${new Date(cutoff).toISOString().slice(0, 10)} · Estrategia: Donchian ${DEFAULT_CONFIG.trend.entryPeriod}/${DEFAULT_CONFIG.trend.exitPeriod}, stop ${DEFAULT_CONFIG.trend.stopAtr} ATR, long+short`);
  console.log(`Contratos elegibles con velas: ${runs.length} (sin velas bajadas: ${missing.length}) · con ≥1 operación: ${symbolsWith(trades)} (vistos ${symbolsWith(seen)}, frescos ${symbolsWith(fresh)})`);
  console.log(`Compuerta de liquidez: promedio ${GATE.days} días de volumen×cierre ≥ ${(GATE.usd / 1e6).toFixed(0)} M USDT · costos 7.5 bps/lado + funding real`);
  const unc = trades.filter((t) => !t.covered);
  console.log(`Operaciones: ${trades.length} (frescas ${fresh.length}, vistas ${seen.length}) · sin cobertura de funding: ${unc.length} · cerradas por baja del contrato: ${trades.filter((t) => t.forced).length}`);
  const fr = trades.filter((t) => t.covered).map((t) => t.fundingR);
  console.log(`Funding por operación: media ${f(dist(fr).mean, 3)}R (positivo = pagó)  long ${f(dist(trades.filter((t) => t.covered && t.side === 'long').map((t) => t.fundingR)).mean, 3)}R  short ${f(dist(trades.filter((t) => t.covered && t.side === 'short').map((t) => t.fundingR)).mean, 3)}R`);

  console.log('\n### 1) VEREDICTO sobre la MUESTRA FRESCA (decide el protocolo; todos los criterios, en ambos tratamientos del funding faltante)');
  const v = verdict(fresh);
  printCriteria(v.excluding);
  printCriteria(v.zeroing);
  console.log(`\n  >>> ${v.validated ? 'CONSISTENTE CON VENTAJA: pasa a modo sombra (no prueba que haya ventaja)' : 'NO VALIDADO'} <<<`);

  console.log('\n### 2) DIAGNÓSTICOS (no deciden)');
  console.log('  R neto con funding, por operación:');
  console.log(line('muestra fresca', nf(fresh)));
  console.log(line('muestra vista (6 originales)', nf(seen)));
  console.log(line('  vista, solo 2021 (nuevo en el tiempo)', nf(seen.filter((t) => new Date(t.entryT).getUTCFullYear() === 2021))));
  console.log(line('  vista, 2022 en adelante', nf(seen.filter((t) => new Date(t.entryT).getUTCFullYear() >= 2022))));
  console.log(line('fresca: contratos VIVOS', nf(fresh.filter((t) => t.status === 'Trading'))));
  console.log(line('fresca: contratos DADOS DE BAJA', nf(fresh.filter((t) => t.status === 'Closed'))));
  console.log(line('fresca: long', nf(fresh.filter((t) => t.side === 'long'))));
  console.log(line('fresca: short', nf(fresh.filter((t) => t.side === 'short'))));
  console.log('  Por año de entrada (fresca):');
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) console.log(line(`    ${y}`, nf(fresh.filter((t) => new Date(t.entryT).getUTCFullYear() === y))));

  console.log('\n  Nulo: entradas AL AZAR con el mismo stop y la misma salida (R neto SIN funding, comparable con la regla sin funding):');
  const rnd: ValTrade[] = [];
  for (const seed of [1, 2, 3]) rnd.push(...runValidation(runs, { ...base, entries: 'random', seed, randomP: 0.01 }).filter((t) => !SEEN.has(t.symbol)));
  console.log(line('regla (fresca, sin funding)', fresh.map((t) => t.netR)));
  console.log(line('azar (fresca, 3 semillas)', rnd.map((t) => t.netR)));

  console.log('\n  Sensibilidad a costos (fresca, R neto con funding):');
  for (const bps of [7.5, 15, 30]) {
    const bt = { ...DEFAULT_BACKTEST, feeBps: bps * (5.5 / 7.5), slippageBps: bps * (2 / 7.5) };
    const t = runValidation(runs, { ...base, bt }).filter((x) => !SEEN.has(x.symbol));
    const c = evaluateCriteria(t, 'excluir');
    console.log(`${line(`${bps} bps por lado`, nf(t))}   S1 ${c.s1.pass ? '✔' : '✘'} IC [${f(c.s1.ci.lo, 2)}, ${f(c.s1.ci.hi, 2)}]`);
  }
  console.log('  Sensibilidad al umbral de liquidez (fresca, R neto con funding):');
  for (const usd of [5e6, 20e6, 50e6]) {
    const t = runValidation(runs, { ...base, gateUsd: usd }).filter((x) => !SEEN.has(x.symbol));
    const c = evaluateCriteria(t, 'excluir');
    console.log(`${line(`${usd / 1e6} M USDT`, nf(t))}   S1 ${c.s1.pass ? '✔' : '✘'} IC [${f(c.s1.ci.lo, 2)}, ${f(c.s1.ci.hi, 2)}]`);
  }

  console.log('\n  EXPLORATORIO (no decide; variantes probadas después del protocolo, tomarlas con pinzas):');
  for (const [name, cfg] of [['Donchian 20/10 long+short', cfgWith({ entryPeriod: 20, exitPeriod: 10 })], ['Donchian 55/20 solo long', cfgWith({ longOnly: true })]] as const) {
    const t = runValidation(runs, { ...base, cfg }).filter((x) => !SEEN.has(x.symbol));
    const c = evaluateCriteria(t, 'excluir');
    console.log(`${line(name, nf(t))}   S1 ${c.s1.pass ? '✔' : '✘'} IC [${f(c.s1.ci.lo, 2)}, ${f(c.s1.ci.hi, 2)}]`);
  }
  console.log(`\nCriterios usados: ${JSON.stringify({ ...PROTOCOL_CRITERIA, reps: undefined })}`);
}

try {
  if (cmd === 'universe') await universe();
  else if (cmd === 'download') await download();
  else if (cmd === 'run') await run();
  else console.error('Uso: npm run validate -- universe [--online] | download | run');
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
