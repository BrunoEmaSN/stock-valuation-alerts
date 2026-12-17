import type { BacktestTrade } from './engine';

const COLUMNS: Array<[string, (t: BacktestTrade) => string | number]> = [
  ['id', (t) => t.id],
  ['rulesVersion', (t) => t.rulesVersion],
  ['side', (t) => t.side],
  ['trigger', (t) => t.trigger],
  ['zoneTools', (t) => t.zoneTools],
  ['signalUtc', (t) => new Date(t.signalT).toISOString()],
  ['exitUtc', (t) => new Date(t.exitT).toISOString()],
  ['entry', (t) => t.entry],
  ['stop', (t) => t.stop],
  ['r', (t) => t.r],
  ['rAtr', (t) => t.rAtr.toFixed(3)],
  ['tp1R', (t) => t.tp1R.toFixed(3)],
  ['tp2R', (t) => t.tp2R.toFixed(3)],
  ['bars', (t) => t.bars],
  ['exits', (t) => t.exits],
  ['grossR', (t) => t.grossR.toFixed(4)],
  ['costR', (t) => t.costR.toFixed(4)],
  ['netR', (t) => t.netR.toFixed(4)],
  ['mfeR', (t) => t.mfeR.toFixed(3)],
  ['maeR', (t) => t.maeR.toFixed(3)],
];

const cell = (v: string | number): string => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV con una fila por operación, para analizar fuera (Python, planilla). Horas en UTC. */
export function tradesToCsv(trades: readonly BacktestTrade[]): string {
  const head = COLUMNS.map(([name]) => name).join(',');
  const rows = trades.map((t) => COLUMNS.map(([, f]) => cell(f(t))).join(','));
  return [head, ...rows].join('\n') + '\n';
}
