/**
 * Investigación de ideas con evidencia pública, sobre los datos congelados de data/ (ver `npm run experiment -- download`).
 *
 *   npm run research -- baseline   # ¿la dirección diaria aporta algo? entradas al azar a favor / en contra / sin criterio
 *   npm run research -- trend      # seguimiento de tendencia clásico (Donchian 20/10, 55/20 y cruce EMA 50/200), diario
 *   npm run research -- robust     # intenta ROMPER el resultado anterior: por año, vecindad de parámetros, costos, concentración y nulo
 *
 * Reglas del juego: parámetros fijados de antemano por convención (no se ajustan), se informan TODAS las variantes
 * (sin elegir la mejor), costos incluidos, y se separa en muestra (< 2024-01-01) de fuera de muestra.
 */
import { parseArgs } from 'node:util';
import { DEFAULT_BACKTEST, type BacktestTrade } from '../src/core/backtest/engine';
import { splitInOut, summarize, type Summary } from '../src/core/backtest/stats';
import { closedCount } from '../src/core/candles';
import { DEFAULT_CONFIG, type RulesConfig } from '../src/core/config';
import { evaluateDirection } from '../src/core/rules/direction';
import { runSeries, type SeriesExits } from '../src/core/research/series';
import { donchian, emaCross, prng, randomStrategy, type RandomMode } from '../src/core/research/strategies';
import { TF_MS, type Candle, type Side } from '../src/core/types';
import { history } from './lib/history-cache';

const SYMBOLS = ['BTC-USDT-PERP', 'ETH-USDT-PERP', 'SOL-USDT-PERP', 'XRP-USDT-PERP', 'DOGE-USDT-PERP', 'BNB-USDT-PERP'];
const D = (s: string) => Date.parse(`${s}T00:00:00Z`);
const FROM = D('2022-01-01');
const SPLIT = D('2024-01-01');
const now = Math.floor(Date.now() / TF_MS['15m']) * TF_MS['15m'];
const cfg: RulesConfig = { ...DEFAULT_CONFIG, exits: { ...DEFAULT_CONFIG.exits, maxHoldBars: 1_000_000 } };
const offline = { offline: true };

const f = (x: number, d = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const line = (s: Summary) =>
  s.n === 0
    ? 'n=0'
    : `n=${String(s.n).padStart(4)} aciertos ${(s.winRate * 100).toFixed(0).padStart(2)}% bruto ${f(s.avgGrossR)}±${(1.96 * s.seNetR).toFixed(2)} neto ${f(s.avgNetR)} total ${f(s.totalNetR, 0).padStart(5)}R PF ${Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞'}`;
const sub = (t: readonly BacktestTrade[], side?: Side) => (side ? t.filter((x) => x.side === side) : t);
const show = (label: string, t: BacktestTrade[], side?: Side) => {
  const { inSample, outSample } = splitInOut(sub(t, side), SPLIT);
  console.log(`  ${label.padEnd(26)} EN MUESTRA ${line(summarize(inSample))}\n  ${''.padEnd(26)} FUERA      ${line(summarize(outSample))}`);
};

const { positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: {} });
const cmd = positionals[0] ?? 'baseline';

if (cmd === 'baseline') {
  // 1h: entradas al azar (misma semilla = mismas velas) con stop 1.5 ATR y salidas 1.5R/3R + trailing; solo cambia el LADO.
  const exits: SeriesExits = { tp1R: 1.5, tp2R: 3, fractions: { tp1: 0.5, tp2: 0.25, runner: 0.25 } };
  const modes: RandomMode[] = ['random', 'aligned', 'counter'];
  const pooled: Record<RandomMode, BacktestTrade[]> = { random: [], aligned: [], counter: [] };
  const seeds = [1, 2, 3];
  for (const symbol of SYMBOLS) {
    const h1 = await history(symbol, '1h', D('2021-12-01'), now, offline);
    const d1 = await history(symbol, '1d', D('2021-01-01'), now, offline);
    // dirección diaria vista SOLO con velas cerradas a la hora de cierre de cada vela de 1h
    const cache = new Map<number, Side | null>();
    const dir = h1.map((c) => {
      const n = closedCount(d1, '1d', c.t + TF_MS['1h']);
      if (!cache.has(n)) {
        const d = evaluateDirection(d1.slice(Math.max(0, n - 300), n), cfg);
        cache.set(n, d.pass ? d.data.side : null);
      }
      return cache.get(n) as Side | null;
    });
    for (const seed of seeds) {
      for (const mode of modes) {
        const r = runSeries({
          name: mode, candles: h1, tf: '1h', fromT: FROM, toT: now, dir, exits, cfg, bt: DEFAULT_BACKTEST,
          strategy: randomStrategy({ p: 0.02, stopAtr: 1.5, seed, mode }),
        });
        pooled[mode].push(...r.trades);
      }
    }
    console.error(`  ${symbol} ok`);
  }
  console.log(`\n### ¿LA DIRECCIÓN DIARIA APORTA INFORMACIÓN? (1h, entradas al azar, stop 1.5 ATR, salidas 1.5R/3R/trailing)`);
  console.log(`6 símbolos · 3 semillas · ${new Date(FROM).toISOString().slice(0, 10)} → hoy · en muestra < ${new Date(SPLIT).toISOString().slice(0, 10)} · costos 7.5 bps/lado`);
  for (const m of modes) show(m === 'random' ? 'lado al azar' : m === 'aligned' ? 'A FAVOR de la dirección' : 'EN CONTRA de la dirección', pooled[m]);
  const diff = (a: BacktestTrade[], b: BacktestTrade[]) => {
    const sa = summarize(a);
    const sb = summarize(b);
    const d = sa.avgGrossR - sb.avgGrossR;
    const se = Math.sqrt(sa.seNetR ** 2 + sb.seNetR ** 2);
    return `${f(d)}R ±${(1.96 * se).toFixed(2)}`;
  };
  const split = (t: BacktestTrade[]) => splitInOut(t, SPLIT);
  console.log(`\n  bruto a favor − en contra:   todo ${diff(pooled.aligned, pooled.counter)}   en muestra ${diff(split(pooled.aligned).inSample, split(pooled.counter).inSample)}   fuera ${diff(split(pooled.aligned).outSample, split(pooled.counter).outSample)}`);
  console.log('  (la dirección aporta información solo si la diferencia es positiva y su intervalo no incluye 0)');
} else if (cmd === 'trend') {
  const exits: SeriesExits = { tp1R: 1e9, tp2R: 1e9, fractions: { tp1: 0, tp2: 0, runner: 1 } };
  type Variant = { name: string; make: (c: Candle[]) => ReturnType<typeof donchian> };
  const V: Variant[] = [];
  for (const longOnly of [false, true]) {
    const tag = longOnly ? ' solo long' : ' long+short';
    V.push({ name: `Donchian 20/10${tag}`, make: (c) => donchian(c, { entry: 20, exit: 10, stopAtr: 2, longOnly }) });
    V.push({ name: `Donchian 55/20${tag}`, make: (c) => donchian(c, { entry: 55, exit: 20, stopAtr: 2, longOnly }) });
    V.push({ name: `Cruce EMA 50/200${tag}`, make: (c) => emaCross(c, { fast: 50, slow: 200, stopAtr: 2, longOnly }) });
  }
  const data = new Map<string, Candle[]>();
  for (const s of SYMBOLS) data.set(s, await history(s, '1d', D('2021-01-01'), now, offline));
  console.log(`\n### SEGUIMIENTO DE TENDENCIA CLÁSICO (velas diarias; stop inicial 2 ATR; sin objetivos; salida por la regla)`);
  console.log(`6 símbolos · ${new Date(FROM).toISOString().slice(0, 10)} → hoy · en muestra < ${new Date(SPLIT).toISOString().slice(0, 10)} · costos 7.5 bps/lado · parámetros por convención, SIN ajustar`);
  for (const v of V) {
    const all: BacktestTrade[] = [];
    const per: Array<[string, BacktestTrade[]]> = [];
    for (const [symbol, d1] of data) {
      const rule = v.make(d1);
      const r = runSeries({ name: v.name, candles: d1, tf: '1d', fromT: FROM, toT: now, strategy: rule.strategy, exitRule: rule.exitRule, exits, atrPeriod: 14, cfg, bt: DEFAULT_BACKTEST });
      all.push(...r.trades);
      per.push([symbol, r.trades]);
    }
    show(v.name, all);
    const pos = per.filter(([, t]) => summarize(splitInOut(t, SPLIT).outSample).totalNetR > 0).length;
    const pct = (t: BacktestTrade[]) => t.reduce((a, x) => a + (x.netR * x.r) / x.entry, 0) * 100;
    console.log(`  ${''.padEnd(26)} símbolos con R neto > 0 fuera de muestra: ${pos}/${per.length} · suma simple de % neto por operación: ${f(pct(splitInOut(all, SPLIT).outSample), 0)}% fuera de muestra`);
  }
  console.log('\n  COMPARACIÓN: comprar y mantener en la misma ventana (cierre inicial → final)');
  for (const [symbol, d1] of data) {
    const i0 = d1.findIndex((c) => c.t >= FROM);
    const a = (d1[i0] as Candle).c;
    const b = (d1[d1.length - 1] as Candle).c;
    const mid = (d1[d1.findIndex((c) => c.t >= SPLIT)] as Candle).c;
    console.log(`    ${symbol.padEnd(15)} todo ${f(((b / a) - 1) * 100, 0)}%   en muestra ${f(((mid / a) - 1) * 100, 0)}%   fuera ${f(((b / mid) - 1) * 100, 0)}%`);
  }
} else if (cmd === 'robust') {
  const exits: SeriesExits = { tp1R: 1e9, tp2R: 1e9, fractions: { tp1: 0, tp2: 0, runner: 1 } };
  const data = new Map<string, Candle[]>();
  for (const s of SYMBOLS) data.set(s, await history(s, '1d', D('2021-01-01'), now, offline));
  const run = (mk: (c: Candle[]) => ReturnType<typeof donchian>, bt = DEFAULT_BACKTEST): BacktestTrade[] => {
    const all: BacktestTrade[] = [];
    for (const [, d1] of data) {
      const rule = mk(d1);
      all.push(...runSeries({ name: 'x', candles: d1, tf: '1d', fromT: FROM, toT: now, strategy: rule.strategy, exitRule: rule.exitRule, exits, cfg, bt }).trades);
    }
    return all;
  };
  const dc = (entry: number, exit: number, stopAtr: number, longOnly = false) => (c: Candle[]) => donchian(c, { entry, exit, stopAtr, longOnly });
  const head = (t: string) => console.log(`\n### ${t}`);

  head('1) POR AÑO (Donchian, 6 símbolos, R neto por operación)');
  for (const [name, mk] of [['20/10 long+short', dc(20, 10, 2)], ['55/20 long+short', dc(55, 20, 2)], ['20/10 solo long', dc(20, 10, 2, true)]] as const) {
    const t = run(mk);
    const cols = [2022, 2023, 2024, 2025, 2026].map((y) => {
      const g = t.filter((x) => new Date(x.signalT).getUTCFullYear() === y);
      const s = summarize(g);
      return `${y}: ${s.n === 0 ? '—' : `${f(s.avgNetR)} (n=${s.n})`}`;
    });
    console.log(`  ${name.padEnd(18)} ${cols.join(' · ')}`);
  }

  head('2) VECINDAD DE PARÁMETROS (no es para elegir: es para ver si el resultado es una meseta o un pico aislado)');
  console.log('  R neto por operación | n  — filas: entrada/salida; columnas: stop en ATR — long+short — EN MUESTRA | FUERA');
  const stops = [1.5, 2, 3];
  console.log(`  ${''.padEnd(10)}${stops.map((x) => `stop ${x}`.padEnd(30)).join('')}`);
  let pos = 0;
  let tot = 0;
  for (const [en, ex] of [[10, 5], [20, 10], [30, 15], [40, 20], [55, 20], [80, 40]] as const) {
    const cells = stops.map((st) => {
      const t = run(dc(en, ex, st));
      const { inSample, outSample } = splitInOut(t, SPLIT);
      const a = summarize(inSample);
      const b = summarize(outSample);
      tot += 2;
      pos += (a.avgNetR > 0 ? 1 : 0) + (b.avgNetR > 0 ? 1 : 0);
      return `${f(a.avgNetR)} n=${a.n} | ${f(b.avgNetR)} n=${b.n}`.padEnd(30);
    });
    console.log(`  ${`${en}/${ex}`.padEnd(10)}${cells.join('')}`);
  }
  console.log(`  celdas con R neto > 0: ${pos}/${tot}`);

  head('3) SENSIBILIDAD A COSTOS (Donchian 20/10 y 55/20, long+short, fuera de muestra)');
  for (const bps of [7.5, 15, 30, 60]) {
    const bt = { ...DEFAULT_BACKTEST, feeBps: bps * (5.5 / 7.5), slippageBps: bps * (2 / 7.5) };
    const a = summarize(splitInOut(run(dc(20, 10, 2), bt), SPLIT).outSample);
    const b = summarize(splitInOut(run(dc(55, 20, 2), bt), SPLIT).outSample);
    console.log(`  ${String(bps).padStart(4)} bps/lado   20/10: neto ${f(a.avgNetR)} total ${f(a.totalNetR, 0)}R   55/20: neto ${f(b.avgNetR)} total ${f(b.totalNetR, 0)}R`);
  }

  head('4) CONCENTRACIÓN Y DURACIÓN (todas las operaciones, 6 símbolos)');
  for (const [name, mk] of [['20/10 long+short', dc(20, 10, 2)], ['55/20 long+short', dc(55, 20, 2)]] as const) {
    const t = run(mk);
    const net = t.map((x) => x.netR).sort((a, b) => b - a);
    const total = net.reduce((a, b) => a + b, 0);
    const top5 = net.slice(0, 5).reduce((a, b) => a + b, 0);
    const median = net[Math.floor(net.length / 2)] as number;
    const s = summarize(t);
    console.log(`  ${name.padEnd(18)} n=${t.length} total ${f(total, 0)}R · las 5 mejores suman ${f(top5, 0)}R (${((top5 / total) * 100).toFixed(0)}% del total) · sin ellas: ${f(total - top5, 0)}R · mediana ${f(median)}R · duración prom. ${s.avgBars.toFixed(0)} días · DD máx ${s.maxDrawdownR.toFixed(0)}R`);
  }

  head('5) NULO: entradas AL AZAR con el mismo stop y la misma salida Donchian (¿importa la regla de entrada?)');
  for (const [name, en, ex] of [['20/10', 20, 10], ['55/20', 55, 20]] as const) {
    const rnd: BacktestTrade[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      for (const [, d1] of data) {
        const rule = donchian(d1, { entry: en, exit: ex, stopAtr: 2 });
        rnd.push(
          ...runSeries({ name: 'azar', candles: d1, tf: '1d', fromT: FROM, toT: now, strategy: randomStrategy({ p: 0.03, stopAtr: 2, seed, mode: 'random' }), exitRule: rule.exitRule, exits, cfg, bt: DEFAULT_BACKTEST }).trades,
        );
      }
    }
    const real = run(dc(en, ex, 2));
    const r1 = summarize(splitInOut(real, SPLIT).outSample);
    const r0 = summarize(splitInOut(rnd, SPLIT).outSample);
    const i1 = summarize(splitInOut(real, SPLIT).inSample);
    const i0 = summarize(splitInOut(rnd, SPLIT).inSample);
    console.log(`  salida ${name}:  regla de entrada  EN MUESTRA ${f(i1.avgNetR)} (n=${i1.n}) · FUERA ${f(r1.avgNetR)} (n=${r1.n})`);
    console.log(`  ${''.padEnd(13)}  entrada AL AZAR    EN MUESTRA ${f(i0.avgNetR)} (n=${i0.n}) · FUERA ${f(r0.avgNetR)} (n=${r0.n})  ±${(1.96 * r0.seNetR).toFixed(2)}`);
  }

  head('6) BOOTSTRAP del R neto medio (todas las operaciones; remuestreo con reemplazo, 10 000 veces; ignora la dependencia entre símbolos)');
  const boot = (xs: number[]) => {
    const B = 10_000;
    const means: number[] = [];
    for (let b = 0; b < B; b++) {
      let sum = 0;
      for (let k = 0; k < xs.length; k++) sum += xs[Math.floor(prng(77, b * 100_003 + k) * xs.length)] as number;
      means.push(sum / xs.length);
    }
    means.sort((p, q) => p - q);
    return { lo: means[Math.floor(B * 0.025)] as number, hi: means[Math.floor(B * 0.975)] as number, pLe0: means.filter((m) => m <= 0).length / B };
  };
  for (const [name, mk] of [['Donchian 20/10 long+short', dc(20, 10, 2)], ['Donchian 55/20 long+short', dc(55, 20, 2)], ['Donchian 20/10 solo long', dc(20, 10, 2, true)], ['Donchian 55/20 solo long', dc(55, 20, 2, true)]] as const) {
    const xs = run(mk).map((x) => x.netR);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const c = boot(xs);
    console.log(`  ${name.padEnd(26)} n=${xs.length} media ${f(m)}R · IC95% [${f(c.lo)}, ${f(c.hi)}] · P(media<=0) = ${(c.pLe0 * 100).toFixed(1)}%`);
  }
} else {
  console.error('Comando desconocido (baseline | trend | robust)');
  process.exitCode = 1;
}
