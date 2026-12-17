import { buildTrade, type BacktestOptions, type BacktestTrade } from '../backtest/engine';
import type { RulesConfig } from '../config';
import { rulesVersion } from '../config';
import { simulateTrade, type TradeSpec } from '../exits/manage';
import { atr as atrSeries } from '../indicators/atr';
import { ema } from '../indicators/ma';
import { TF_MS, type Candle, type Side, type Tf } from '../types';

/** Lo que una estrategia de investigación puede ver al decidir en el CIERRE de la vela i. */
export interface SeriesAux {
  candles: readonly Candle[];
  /** ATR (Wilder) causal de la misma serie */
  atr: readonly number[];
  /** dirección de una temporalidad mayor ya calculada vela a vela (solo con velas cerradas); opcional */
  dir?: readonly (Side | null)[];
}

export interface SeriesSignal {
  side: Side;
  /** distancia del stop en precio (= 1R) */
  stopDist: number;
}

/** Decide en el cierre de la vela `i` usando solo velas <= i. */
export type SeriesStrategy = (i: number, aux: SeriesAux) => SeriesSignal | undefined;

export interface SeriesExits {
  /** objetivos en múltiplos de R (un número enorme los desactiva: seguimiento de tendencia puro) */
  tp1R: number;
  tp2R: number;
  fractions: { tp1: number; tp2: number; runner: number };
}

export interface SeriesInput {
  name: string;
  candles: readonly Candle[];
  tf: Tf;
  /** se decide en las velas con apertura >= fromT y cierre <= toT */
  fromT: number;
  toT: number;
  strategy: SeriesStrategy;
  exits: SeriesExits;
  /** salida definida por la estrategia, evaluada en el cierre de cada vela posterior a la entrada */
  exitRule?: (i: number, side: Side) => string | undefined;
  atrPeriod?: number;
  dir?: readonly (Side | null)[];
  cfg: RulesConfig;
  bt: BacktestOptions;
}

export interface SeriesResult {
  trades: BacktestTrade[];
  openAtEnd?: BacktestTrade;
  signals: number;
}

/**
 * Corredor genérico para probar ideas sobre UNA serie de velas, con las mismas salidas, costos y registro
 * que el backtest principal. Entrada = cierre de la vela de la señal. Una posición a la vez, sin look-ahead.
 */
export function runSeries(input: SeriesInput): SeriesResult {
  const { candles, cfg, bt } = input;
  const step = TF_MS[input.tf];
  let end = 0;
  while (end < candles.length && (candles[end] as Candle).t + step <= input.toT) end++;
  const series = candles.slice(0, end);
  const aux: SeriesAux = { candles: series, atr: atrSeries(series, input.atrPeriod ?? 14), ...(input.dir ? { dir: input.dir } : {}) };
  const emaSeries = ema(
    series.map((c) => c.c),
    cfg.exits.trailEmaPeriod,
  );
  const idxByT = new Map(series.map((c, i) => [c.t, i]));
  const version = rulesVersion(cfg);

  const trades: BacktestTrade[] = [];
  let signals = 0;
  let i = series.findIndex((c) => c.t >= input.fromT);
  if (i < 0) i = series.length;
  while (i < series.length) {
    const sig = input.strategy(i, aux);
    if (!sig || !(sig.stopDist > 0) || !Number.isFinite(sig.stopDist)) {
      i++;
      continue;
    }
    signals++;
    const entry = (series[i] as Candle).c;
    const sign = sig.side === 'long' ? 1 : -1;
    const r = sig.stopDist;
    const spec: TradeSpec = {
      side: sig.side,
      entry,
      stop: entry - sign * r,
      r,
      tp1: entry + sign * input.exits.tp1R * r,
      tp2: entry + sign * input.exits.tp2R * r,
      fractions: input.exits.fractions,
    };
    const pos = simulateTrade({
      spec,
      candles: series,
      entryIndex: i,
      cfg,
      emaSeries,
      ...(input.exitRule ? { contextExit: (j: number) => input.exitRule?.(j, sig.side) } : {}),
    });
    const lastFill = pos.fills[pos.fills.length - 1];
    const exitIdx = pos.closed && lastFill ? (idxByT.get(lastFill.t) ?? series.length - 1) : series.length - 1;
    const atrHere = aux.atr[i] ?? Number.NaN;
    const trade = buildTrade({
      id: trades.length + 1,
      rulesVersion: version,
      spec,
      pos,
      series,
      entryIndex: i,
      exitIdx,
      bt,
      meta: {
        trigger: input.name,
        zoneTools: '',
        rAtr: Number.isFinite(atrHere) && atrHere > 0 ? r / atrHere : 0,
        tp1R: input.exits.tp1R,
        tp2R: input.exits.tp2R,
      },
    });
    if (!pos.closed) return { trades, openAtEnd: trade, signals };
    trades.push(trade);
    i = exitIdx + 1;
  }
  return { trades, signals };
}
