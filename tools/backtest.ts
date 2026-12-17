/**
 * Backtest sobre historia real de Bybit (datos públicos, sin API key).
 *
 *   npm run backtest                                  # BTC-USDT-PERP, último año
 *   npm run backtest -- ETH-USDT-PERP --from 2025-06-01 --to 2026-06-01
 *   npm run backtest -- --split 0.7                   # fracción cronológica en muestra
 *   npm run backtest -- --split 2026-06-01            # o una fecha de corte
 *   npm run backtest -- --set zone.swingAtrMult=2     # probar otra configuración (no es calibrar)
 *   npm run backtest -- --fee-bps 5.5 --slip-bps 2 --no-context-exit
 *   npm run backtest -- --direction-tf 1w --set direction.minCandles=70   # dirección con velas semanales
 *   npm run backtest -- --set filters.minRAtr=0.5 --set filters.sessionEnabled=false
 *
 * La historia se baja una vez y se guarda en data/ (ignorado por git). --refresh la vuelve a bajar.
 * Escribe out/backtest-<símbolo>.csv con una fila por operación.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { applyOverrides } from '../src/app/inspect';
import { formatBacktest } from '../src/app/backtest';
import { tradesToCsv } from '../src/core/backtest/csv';
import { DEFAULT_BACKTEST, WINDOWS, runBacktest, type BacktestOptions } from '../src/core/backtest/engine';
import { findGaps } from '../src/core/candles';
import { DEFAULT_CONFIG, rulesVersion } from '../src/core/config';
import { TF_MS } from '../src/core/types';
import { history } from './lib/history-cache';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    split: { type: 'string', default: '0.7' },
    set: { type: 'string', multiple: true, default: [] },
    'fee-bps': { type: 'string' },
    'slip-bps': { type: 'string' },
    'no-context-exit': { type: 'boolean', default: false },
    'direction-tf': { type: 'string', default: '1d' },
    refresh: { type: 'boolean', default: false },
    offline: { type: 'boolean', default: false },
    csv: { type: 'string' },
  },
});

const num = (v: string | undefined, d: number): number => {
  if (v === undefined) return d;
  const x = Number(v);
  if (!Number.isFinite(x) || x < 0) throw new Error(`valor inválido "${v}"`);
  return x;
};
const date = (v: string, name: string): number => {
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(t)) throw new Error(`--${name} debe ser AAAA-MM-DD (recibí "${v}")`);
  return t;
};

try {
  const symbol = positionals[0] ?? 'BTC-USDT-PERP';
  const step = TF_MS['15m'];
  const now = Math.floor(Date.now() / step) * step;
  const toT = values.to ? date(values.to, 'to') : now;
  const fromT = values.from ? date(values.from, 'from') : toT - 365 * TF_MS['1d'];
  if (!(fromT < toT)) throw new Error('--from debe ser anterior a --to');
  const sp = values.split ?? '0.7';
  const splitT = sp.includes('-') ? date(sp, 'split') : fromT + num(sp, 0.7) * (toT - fromT);
  const dirTf = values['direction-tf'];
  if (dirTf !== '1d' && dirTf !== '1w') throw new Error('--direction-tf debe ser 1d o 1w');
  const cfg = applyOverrides(DEFAULT_CONFIG, values.set ?? []);
  const bt: BacktestOptions = {
    ...DEFAULT_BACKTEST,
    feeBps: num(values['fee-bps'], DEFAULT_BACKTEST.feeBps),
    slippageBps: num(values['slip-bps'], DEFAULT_BACKTEST.slippageBps),
    contextExit: !values['no-context-exit'],
    directionTf: dirTf,
  };

  console.error(`Historia de ${symbol} (Bybit)…`);
  const needTo = Math.min(now, toT);
  const dirWindow = dirTf === '1w' ? WINDOWS.w1 : WINDOWS.d1;
  const [dir, h1, m15] = [
    await history(symbol, dirTf, fromT - (dirWindow + 2) * TF_MS[dirTf], needTo, { refresh: values.refresh ?? false, offline: values.offline ?? false }),
    await history(symbol, '1h', fromT - (WINDOWS.h1 + 2) * TF_MS['1h'], needTo, { refresh: values.refresh ?? false, offline: values.offline ?? false }),
    await history(symbol, '15m', fromT - (WINDOWS.m15 + 2) * step, needTo, { refresh: values.refresh ?? false, offline: values.offline ?? false }),
  ];

  const result = runBacktest({ dir, h1, m15, fromT, toT, cfg, bt });
  console.log(
    formatBacktest({
      symbol,
      provider: 'bybit',
      fromT,
      toT,
      splitT,
      rulesVersion: rulesVersion(cfg),
      bt,
      counts: { dir: dir.length, h1: h1.length, m15: m15.length },
      gaps: { dir: findGaps(dir, dirTf), h1: findGaps(h1, '1h'), m15: findGaps(m15, '15m') },
      result,
    }),
  );

  mkdirSync('out', { recursive: true });
  const csv = values.csv ?? `out/backtest-${symbol}.csv`;
  writeFileSync(csv, tradesToCsv(result.trades));
  console.error(`\nCSV: ${csv}`);
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
