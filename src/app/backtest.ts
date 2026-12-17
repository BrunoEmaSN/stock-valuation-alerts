import type { BacktestOptions, BacktestResult, BacktestTrade } from '../core/backtest/engine';
import { MIN_TRADES, groupSummary, splitInOut, summarize, type Summary } from '../core/backtest/stats';
import type { Gap } from '../core/candles';

const sgn = (x: number, d = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Una línea de resumen. Con pocas operaciones avisa que el promedio no es confiable. */
export function summaryLine(s: Summary): string {
  if (s.n === 0) return 'sin operaciones';
  const pf = Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞';
  const warn = s.enough ? '' : `  ⚠ n<${MIN_TRADES}: no concluyente`;
  return (
    `n=${s.n} · aciertos ${(s.winRate * 100).toFixed(0)}% · R neto prom. ${sgn(s.avgNetR)} ±${(1.96 * s.seNetR).toFixed(2)} (95%)` +
    ` · total ${sgn(s.totalNetR, 1)}R (bruto ${sgn(s.totalGrossR, 1)}R) · PF ${pf} · DD máx ${s.maxDrawdownR.toFixed(1)}R · racha perd. ${s.maxLosingStreak}${warn}`
  );
}

export interface BacktestReportInput {
  symbol: string;
  provider: string;
  fromT: number;
  toT: number;
  /** corte en muestra / fuera de muestra (ms UTC) */
  splitT: number;
  rulesVersion: string;
  bt: BacktestOptions;
  counts: { dir: number; h1: number; m15: number };
  gaps: { dir: Gap[]; h1: Gap[]; m15: Gap[] };
  result: BacktestResult;
}

function group(title: string, trades: readonly BacktestTrade[], key: (t: BacktestTrade) => string): string[] {
  const out = [title];
  const g = groupSummary(trades, key).sort((a, b) => b.summary.n - a.summary.n);
  if (g.length === 0) out.push('    (sin operaciones)');
  for (const { key: k, summary } of g) out.push(`    ${k.padEnd(14)} ${summaryLine(summary)}`);
  return out;
}

/** Informe de texto del backtest. Puro: mismo resultado, mismo texto. Horas en UTC. */
export function formatBacktest(i: BacktestReportInput): string {
  const { result: r, bt } = i;
  const trades = r.trades;
  const f = r.funnel;
  const out: string[] = [];
  out.push(`=== BACKTEST ${i.symbol} · ${i.provider} · ${day(i.fromT)} → ${day(i.toT)} (UTC) ===`);
  out.push(`Reglas ${i.rulesVersion} · costos por lado: comisión ${bt.feeBps} + deslizamiento ${bt.slippageBps} bps (SIN funding) · salida por contexto: ${bt.contextExit ? 'sí' : 'no'}`);
  out.push(`Datos: 15m ${i.counts.m15} · 1h ${i.counts.h1} · dirección ${bt.directionTf} ${i.counts.dir}`);
  const holes = (['m15', 'h1', 'dir'] as const).filter((k) => i.gaps[k].length > 0);
  out.push(holes.length ? `⚠ Huecos en los datos: ${holes.map((k) => `${k} (${i.gaps[k].length})`).join(', ')}` : 'Huecos en los datos: ninguno');
  out.push('');

  out.push('EMBUDO (velas de 15m con la posición cerrada)');
  const pct = (x: number) => (f.evaluations ? ` (${((x / f.evaluations) * 100).toFixed(1)}%)` : '');
  out.push(`    fuera de la ventana   ${f.outsideWindow} (no se evalúan)`);
  out.push(`    evaluaciones          ${f.evaluations}`);
  out.push(`    cortadas en dirección ${f.stoppedAt.direction}${pct(f.stoppedAt.direction)}`);
  out.push(`    cortadas en zona      ${f.stoppedAt.zone}${pct(f.stoppedAt.zone)}`);
  out.push(`    cortadas en disparador ${f.stoppedAt.trigger}${pct(f.stoppedAt.trigger)}`);
  out.push(`    señales               ${f.signals} · sin plan (riesgo ${f.planFailed.risk}, objetivos ${f.planFailed.exits}, filtros ${f.planFailed.filter}) · operaciones ${f.trades}${r.openAtEnd ? ' + 1 abierta al final (no cuenta)' : ''}`);
  out.push('');

  out.push('RESULTADO (en R; neto de costos)');
  out.push(`    todas        ${summaryLine(summarize(trades))}`);
  const { inSample, outSample } = splitInOut(trades, i.splitT);
  out.push(`    en muestra   ${summaryLine(summarize(inSample))}   [antes de ${day(i.splitT)}]`);
  out.push(`    fuera de m.  ${summaryLine(summarize(outSample))}   [desde ${day(i.splitT)}]`);
  out.push('');
  out.push(...group('POR LADO', trades, (t) => t.side));
  out.push(...group('POR DISPARADOR', trades, (t) => t.trigger));
  out.push(...group('POR HERRAMIENTAS DE LA ZONA', trades, (t) => t.zoneTools));
  out.push(...group('POR SECUENCIA DE SALIDAS', trades, (t) => t.exits));
  out.push('');

  const s = summarize(trades);
  out.push('LECTURA');
  if (s.n === 0) out.push('    No hubo operaciones: no hay nada que evaluar. Mirá el embudo para ver dónde se cortan las señales.');
  else {
    if (!s.enough) out.push(`    Hay ${s.n} operaciones y el mínimo para sacar conclusiones es ${MIN_TRADES}. Esto NO valida ni descarta la estrategia.`);
    out.push(`    El costo promedio fue ${s.avgCostR.toFixed(2)}R por operación: es lo que separa el bruto del neto.`);
    out.push('    Los parámetros son hipótesis. No los ajustes mirando este informe: eso sobreajusta a este período.');
  }
  return out.join('\n');
}
