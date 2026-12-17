import { closedCount } from '../candles';
import type { RulesConfig } from '../config';
import { simulateTrade, type Position, type TradeSpec } from '../exits/manage';
import { inSession } from '../filters';
import { evaluateDirection } from '../rules/direction';
import { ema } from '../indicators/ma';
import { evaluateContext, evaluateEntryFrom, type EntryContext, type EntryResult } from '../pipeline';
import { planTrade } from '../trade';
import { TF_MS, type Candle, type Side, type Tf } from '../types';

/** Ventanas de datos que lee cada evaluación: las mismas que pide el Worker en producción. */
export const WINDOWS = { d1: 300, w1: 150, h1: 500, m15: 200 } as const;

/** Supuestos de ejecución. NO son reglas de la estrategia: no van en RulesConfig ni cambian rulesVersion. */
export interface BacktestOptions {
  /** riesgo por operación (solo escala el tamaño; los resultados se miden en R) */
  riskAmount: number;
  /** comisión por lado, en puntos básicos del precio (taker) */
  feeBps: number;
  /** deslizamiento por lado, en puntos básicos del precio */
  slippageBps: number;
  /** cerrar la operación si la dirección (de la temporalidad alta) deja de acompañar su lado */
  contextExit: boolean;
  /** temporalidad de la regla de dirección: diaria (por defecto) o semanal */
  directionTf: Extract<Tf, '1d' | '1w'>;
}

export const DEFAULT_BACKTEST: BacktestOptions = {
  riskAmount: 100,
  feeBps: 5.5,
  slippageBps: 2,
  contextExit: true,
  directionTf: '1d',
};

export interface BacktestTrade {
  id: number;
  rulesVersion: string;
  side: Side;
  trigger: string;
  zoneTools: string;
  /** apertura de la vela 15m cuyo cierre dio la señal (la entrada es ese cierre) */
  signalT: number;
  entry: number;
  stop: number;
  r: number;
  rAtr: number;
  tp1R: number;
  tp2R: number;
  /** apertura de la vela del último cierre */
  exitT: number;
  bars: number;
  exits: string;
  grossR: number;
  costR: number;
  netR: number;
  /** máxima ganancia / pérdida flotante durante la operación, en R */
  mfeR: number;
  maeR: number;
}

export interface Funnel {
  /** velas 15m que no se evaluaron por estar fuera de la ventana operativa */
  outsideWindow: number;
  evaluations: number;
  stoppedAt: { direction: number; zone: number; trigger: number };
  signals: number;
  planFailed: { risk: number; exits: number; filter: number };
  trades: number;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  /** operación todavía abierta cuando se acabaron los datos (no entra en las estadísticas) */
  openAtEnd?: BacktestTrade;
  funnel: Funnel;
}

export interface BacktestInput {
  /** velas de la temporalidad de dirección (`bt.directionTf`), ascendentes */
  dir: readonly Candle[];
  h1: readonly Candle[];
  m15: readonly Candle[];
  /** se evalúan las velas 15m cuya apertura es >= fromT y cuyo cierre es <= toT (ms UTC) */
  fromT: number;
  toT: number;
  cfg: RulesConfig;
  bt: BacktestOptions;
  /** gancho de diagnóstico: recibe cada decisión del pipeline (índice de la vela 15m, hora de decisión y resultado) */
  trace?: (e: { i: number; T: number; result: EntryResult }) => void;
}

export interface BuildTradeInput {
  id: number;
  rulesVersion: string;
  spec: TradeSpec;
  pos: Position;
  series: readonly Candle[];
  entryIndex: number;
  /** índice de la vela del último cierre (o de la última vela si la posición sigue abierta) */
  exitIdx: number;
  bt: BacktestOptions;
  meta: { trigger: string; zoneTools: string; rAtr: number; tp1R: number; tp2R: number };
}

/** Arma el registro de una operación: resultado bruto, costos de entrada y de cada salida, y recorrido flotante (MFE/MAE). */
export function buildTrade(a: BuildTradeInput): BacktestTrade {
  const { spec, pos, series, entryIndex, exitIdx, bt } = a;
  const sign = spec.side === 'long' ? 1 : -1;
  let mfe = 0;
  let mae = 0;
  for (let j = entryIndex + 1; j <= exitIdx; j++) {
    const c = series[j] as Candle;
    const best = sign === 1 ? c.h : c.l;
    const worst = sign === 1 ? c.l : c.h;
    mfe = Math.max(mfe, (sign * (best - spec.entry)) / spec.r);
    mae = Math.min(mae, (sign * (worst - spec.entry)) / spec.r);
  }
  const bps = (bt.feeBps + bt.slippageBps) / 10_000;
  const costR = (spec.entry * bps + pos.fills.reduce((x, f) => x + f.fraction * f.price * bps, 0)) / spec.r;
  const lastFill = pos.fills[pos.fills.length - 1];
  return {
    id: a.id,
    rulesVersion: a.rulesVersion,
    side: spec.side,
    trigger: a.meta.trigger,
    zoneTools: a.meta.zoneTools,
    signalT: (series[entryIndex] as Candle).t,
    entry: spec.entry,
    stop: spec.stop,
    r: spec.r,
    rAtr: a.meta.rAtr,
    tp1R: a.meta.tp1R,
    tp2R: a.meta.tp2R,
    exitT: lastFill?.t ?? (series[exitIdx] as Candle).t,
    bars: pos.bars,
    exits: [...new Set(pos.fills.map((f) => f.reason))].join('>'),
    grossR: pos.realizedR,
    costR,
    netR: pos.realizedR - costR,
    mfeR: mfe,
    maeR: mae,
  };
}

const win = <T>(arr: readonly T[], n: number, w: number): T[] => arr.slice(Math.max(0, n - w), n);

/**
 * Reproduce el sistema vela 15m por vela 15m con el MISMO pipeline que usará el Worker.
 * Sin look-ahead: en cada instante T solo ve velas cerradas a T. Una posición a la vez.
 * Entrada = cierre de la vela del disparador; salidas con `simulateTrade`; costos aparte.
 */
export function runBacktest(input: BacktestInput): BacktestResult {
  const { dir, h1, cfg, bt } = input;
  const dirWindow = bt.directionTf === '1w' ? WINDOWS.w1 : WINDOWS.d1;
  const step = TF_MS['15m'];
  let end = 0;
  while (end < input.m15.length && (input.m15[end] as Candle).t + step <= input.toT) end++;
  const series = input.m15.slice(0, end);
  const idxByT = new Map(series.map((c, i) => [c.t, i]));

  const funnel: Funnel = {
    outsideWindow: 0,
    evaluations: 0,
    stoppedAt: { direction: 0, zone: 0, trigger: 0 },
    signals: 0,
    planFailed: { risk: 0, exits: 0, filter: 0 },
    trades: 0,
  };
  const trades: BacktestTrade[] = [];
  const breaks = new Map<string, number>();
  const emaSeries = ema(
    series.map((c) => c.c),
    cfg.exits.trailEmaPeriod,
  );
  // El contexto (dirección + zonas) solo cambia cuando cierra una vela diaria/semanal u horaria nueva.
  let ctxKey = '';
  let ctx: EntryContext = { pass: false, stage: 'direction', reason: 'sin evaluar' };
  const contextAt = (nd: number, nh: number): EntryContext => {
    const key = `${nd}:${nh}`;
    if (key !== ctxKey) {
      ctx = evaluateContext(win(dir, nd, dirWindow), win(h1, nh, WINDOWS.h1), cfg);
      ctxKey = key;
    }
    return ctx;
  };
  // Dirección sola, para la salida por contexto (la memoria evita repetirla en cada vela).
  const dirCache = new Map<number, Side | null>();
  const sideAt = (T: number): Side | null => {
    const n = closedCount(dir, bt.directionTf, T);
    const hit = dirCache.get(n);
    if (hit !== undefined) return hit;
    const d = evaluateDirection(win(dir, n, dirWindow), cfg);
    const side = d.pass ? d.data.side : null;
    dirCache.set(n, side);
    return side;
  };

  let i = series.findIndex((c) => c.t >= input.fromT);
  if (i < 0) i = series.length;
  while (i < series.length) {
    const T = (series[i] as Candle).t + step;
    if (!inSession(T, cfg)) {
      funnel.outsideWindow++;
      i++;
      continue;
    }
    const r = evaluateEntryFrom(
      contextAt(closedCount(dir, bt.directionTf, T), closedCount(h1, '1h', T)),
      win(series, i + 1, WINDOWS.m15),
      breaks,
      cfg,
    );
    funnel.evaluations++;
    input.trace?.({ i, T, result: r });
    if (r.breakObserved) breaks.set(r.breakObserved.levelKey, (breaks.get(r.breakObserved.levelKey) ?? 0) + 1);
    if (!r.pass) {
      funnel.stoppedAt[r.stage]++;
      i++;
      continue;
    }
    funnel.signals++;
    const entryPrice = (series[i] as Candle).c;
    const plan = planTrade({ entry: r, entryPrice, riskAmount: bt.riskAmount, cfg });
    if (!plan.pass) {
      funnel.planFailed[plan.stage]++;
      i++;
      continue;
    }

    const { spec } = plan.plan;
    const pos = simulateTrade({
      spec,
      candles: series,
      entryIndex: i,
      cfg,
      emaSeries,
      ...(bt.contextExit
        ? {
            contextExit: (j: number) =>
              sideAt((series[j] as Candle).t + step) === spec.side ? undefined : 'dirección diaria invalidada',
          }
        : {}),
    });

    const lastFill = pos.fills[pos.fills.length - 1];
    const exitIdx = pos.closed && lastFill ? (idxByT.get(lastFill.t) ?? series.length - 1) : series.length - 1;
    const trade = buildTrade({
      id: trades.length + 1,
      rulesVersion: plan.plan.rulesVersion,
      spec,
      pos,
      series,
      entryIndex: i,
      exitIdx,
      bt,
      meta: {
        trigger: r.trigger.kind,
        zoneTools: r.zone.tools.join('+'),
        rAtr: plan.plan.risk.rAtr,
        tp1R: plan.plan.targets.tp1R,
        tp2R: plan.plan.targets.tp2R,
      },
    });
    if (!pos.closed) return { trades, openAtEnd: trade, funnel };
    trades.push(trade);
    funnel.trades++;
    i = exitIdx + 1;
  }
  return { trades, funnel };
}
