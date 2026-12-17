/**
 * Experimentos del backtest sobre varios símbolos y años, con partición cronológica
 * en muestra (donde se ELIGE) y fuera de muestra (donde se EVALÚA lo elegido).
 *
 *   npm run experiment -- download                  # baja la historia de todos los símbolos
 *   npm run experiment -- minr                      # R mínimo: múltiplo de ATR vs múltiplo del costo
 *   npm run experiment -- weekly                    # dirección diaria vs semanal
 *   npm run experiment -- minr --symbols BTC-USDT-PERP,ETH-USDT-PERP
 *
 * Regla de decisión (fijada ANTES de mirar resultados): dentro de cada familia se elige el umbral con
 * mayor R neto total EN MUESTRA; las familias se comparan por lo que hacen FUERA de muestra.
 */
import { parseArgs } from 'node:util';
import { applyOverrides } from '../src/app/inspect';
import { DEFAULT_BACKTEST, WINDOWS, runBacktest, type BacktestOptions, type BacktestTrade } from '../src/core/backtest/engine';
import { splitInOut, summarize, type Summary } from '../src/core/backtest/stats';
import { DEFAULT_CONFIG } from '../src/core/config';
import { TF_MS, type Candle, type Tf } from '../src/core/types';
import { history } from './lib/history-cache';

const SYMBOLS = ['BTC-USDT-PERP', 'ETH-USDT-PERP', 'SOL-USDT-PERP', 'XRP-USDT-PERP', 'DOGE-USDT-PERP', 'BNB-USDT-PERP'];
const D = (s: string) => Date.parse(`${s}T00:00:00Z`);
const now = Math.floor(Date.now() / TF_MS['15m']) * TF_MS['15m'];

/** Desde cuándo se baja cada temporalidad (cubre ventanas de lectura + calentamiento). */
const NEED_FROM: Record<Tf, number> = { '15m': D('2021-12-01'), '1h': D('2021-12-01'), '1d': D('2021-01-01'), '1w': D('2020-01-01') };

interface Data {
  symbol: string;
  m15: Candle[];
  h1: Candle[];
  dir: Record<'1d' | '1w', Candle[]>;
}

/** Por defecto usa SOLO la caché (datos congelados = resultados reproducibles); `download` o --online la actualizan. */
async function load(symbol: string, offline: boolean): Promise<Data> {
  const o = { offline };
  return {
    symbol,
    m15: await history(symbol, '15m', NEED_FROM['15m'], now, o),
    h1: await history(symbol, '1h', NEED_FROM['1h'], now, o),
    dir: { '1d': await history(symbol, '1d', NEED_FROM['1d'], now, o), '1w': await history(symbol, '1w', NEED_FROM['1w'], now, o) },
  };
}

interface Variant {
  name: string;
  family: string;
  set: string[];
  bt?: Partial<BacktestOptions>;
}
interface Window {
  label: string;
  from: number;
  split: number;
}

function runVariant(data: Data[], v: Variant, w: Window): { all: BacktestTrade[]; perSymbol: Map<string, BacktestTrade[]> } {
  const cfg = applyOverrides(DEFAULT_CONFIG, v.set);
  const bt: BacktestOptions = { ...DEFAULT_BACKTEST, ...v.bt };
  const all: BacktestTrade[] = [];
  const perSymbol = new Map<string, BacktestTrade[]>();
  for (const d of data) {
    const r = runBacktest({ dir: d.dir[bt.directionTf], h1: d.h1, m15: d.m15, fromT: w.from, toT: now, cfg, bt });
    perSymbol.set(d.symbol, r.trades);
    all.push(...r.trades);
  }
  return { all, perSymbol };
}

const f = (x: number, d = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const cell = (s: Summary) =>
  s.n === 0 ? '   n=0'.padEnd(52) : `n=${String(s.n).padStart(4)} bruto ${f(s.avgGrossR)} neto ${f(s.avgNetR)}±${(1.96 * s.seNetR).toFixed(2)} total ${f(s.totalNetR, 0).padStart(6)}R PF ${Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞'}`;

async function grid(title: string, variants: Variant[], data: Data[], w: Window): Promise<Array<{ v: Variant; ins: Summary; out: Summary }>> {
  console.log(`\n### ${title}`);
  console.log(`ventana ${new Date(w.from).toISOString().slice(0, 10)} → hoy · en muestra < ${new Date(w.split).toISOString().slice(0, 10)} · ${data.length} símbolos`);
  const rows: Array<{ v: Variant; ins: Summary; out: Summary }> = [];
  for (const v of variants) {
    const { all, perSymbol } = runVariant(data, v, w);
    const { inSample, outSample } = splitInOut(all, w.split);
    const ins = summarize(inSample);
    const out = summarize(outSample);
    rows.push({ v, ins, out });
    const pos = [...perSymbol.values()].filter((t) => summarize(splitInOut(t, w.split).outSample).totalNetR > 0).length;
    console.log(`${v.name.padEnd(22)} EN MUESTRA ${cell(ins)} | FUERA ${cell(out)} | símbolos + fuera: ${pos}/${data.length}`);
  }
  return rows;
}

function pickBest(rows: Array<{ v: Variant; ins: Summary; out: Summary }>, family: string) {
  const g = rows.filter((r) => r.v.family === family && r.ins.n >= 30);
  return g.sort((a, b) => b.ins.totalNetR - a.ins.totalNetR)[0];
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { symbols: { type: 'string' }, online: { type: 'boolean', default: false } },
});
const symbols = values.symbols ? values.symbols.split(',') : SYMBOLS;
const cmd = positionals[0] ?? 'minr';

if (cmd === 'download') {
  for (const s of symbols) await load(s, false);
  console.log('Historia lista en data/.');
} else {
  const data: Data[] = [];
  for (const s of symbols) data.push(await load(s, !values.online));
  const end = Math.min(...data.map((d) => (d.m15[d.m15.length - 1] as Candle).t));
  console.log(`Datos congelados hasta ${new Date(end).toISOString().slice(0, 16)}Z`);

  if (cmd === 'minr') {
    const w: Window = { label: 'W1', from: D('2022-01-01'), split: D('2024-01-01') };
    const off = ['filters.sessionEnabled=false', 'filters.rejectBrokenZone=false'];
    const V: Variant[] = [
      { name: 'sin filtros', family: 'ref', set: off },
      { name: 'ventana+zona intacta', family: 'ref', set: [] },
      ...[0.4, 0.5, 0.6, 0.75, 1, 1.25].map((x) => ({ name: `R >= ${x} ATR`, family: 'atr', set: [`filters.minRAtr=${x}`] })),
      ...[2, 3, 4, 5, 7, 10].map((x) => ({ name: `costo <= ${(1 / x).toFixed(2)}R`, family: 'cost', set: [`filters.minRCostMult=${x}`] })),
    ];
    const rows = await grid('R MÍNIMO: múltiplo de ATR vs múltiplo del costo', V, data, w);
    const a = pickBest(rows, 'atr');
    const c = pickBest(rows, 'cost');
    console.log('\nELEGIDOS (por R neto total EN MUESTRA, n>=30):');
    for (const r of [a, c]) if (r) console.log(`  ${r.v.name.padEnd(20)} fuera de muestra: ${cell(r.out)}`);
  } else if (cmd === 'weekly') {
    const w: Window = { label: 'W2', from: D('2023-03-01'), split: D('2025-01-01') };
    const wk = (extra: string[] = []) => ['direction.minCandles=70', ...extra];
    const V: Variant[] = [
      { name: 'diaria (referencia)', family: 'd', set: [] },
      { name: 'semanal EMA50', family: 'w', set: wk(), bt: { directionTf: '1w' } },
      { name: 'semanal EMA20', family: 'w', set: wk(['direction.emaPeriod=20']), bt: { directionTf: '1w' } },
      { name: 'semanal EMA10', family: 'w', set: wk(['direction.emaPeriod=10']), bt: { directionTf: '1w' } },
    ];
    await grid('DIRECCIÓN: diaria vs semanal (mismos filtros)', V, data, w);
    console.log(`\n(ventana de lectura semanal ${WINDOWS.w1} velas; minCandles semanal 70)`);
  } else {
    console.error(`Comando desconocido "${cmd}" (download | minr | weekly)`);
    process.exitCode = 1;
  }
}
