import type { RulesConfig } from '../config';
import { ema } from '../indicators/ma';
import { mirrorCandle } from '../mirror';
import type { Candle, Side } from '../types';

export type FillReason = 'stop' | 'breakeven' | 'tp1' | 'tp2' | 'trail' | 'time' | 'context';
type Part = 'tp1' | 'tp2' | 'runner';

export interface Fill {
  t: number;
  price: number;
  /** fracción de la posición original que se cerró */
  fraction: number;
  reason: FillReason;
  /** aporte de este cierre al resultado, en R (ya ponderado por la fracción) */
  r: number;
}

export interface TradeSpec {
  side: Side;
  entry: number;
  stop: number;
  /** 1R en precio */
  r: number;
  tp1: number;
  tp2: number;
  fractions: { tp1: number; tp2: number; runner: number };
}

export interface Position extends TradeSpec {
  /** stop vigente (arranca en `initialStop`; pasa a la entrada tras el objetivo 1) */
  currentStop: number;
  /** fracciones todavía abiertas */
  open: Record<Part, number>;
  tp1Done: boolean;
  bars: number;
  realizedR: number;
  closed: boolean;
  fills: Fill[];
}

export interface StepContext {
  /** EMA del trailing calculada con velas <= la vela actual (NaN = todavía sin datos) */
  ema: number;
  /** motivo de salida por contexto (p. ej. la dirección diaria se invalidó); lo decide el llamador */
  contextExit?: string;
}

export function openPosition(spec: TradeSpec): Position {
  return {
    ...spec,
    currentStop: spec.stop,
    open: { ...spec.fractions },
    tp1Done: false,
    bars: 0,
    realizedR: 0,
    closed: false,
    fills: [],
  };
}

const PARTS: Part[] = ['tp1', 'tp2', 'runner'];

/**
 * Avanza la posición con UNA vela cerrada posterior a la entrada (sin look-ahead: solo usa esa vela y el contexto dado).
 * Orden dentro de la vela, conservador: 1) stop, 2) objetivos 1 y 2, 3) al cierre: trailing del runner, contexto y tiempo.
 * Si una vela toca stop y objetivo, gana el stop. El stop en breakeven rige desde la vela siguiente.
 * Si la vela abre más allá del stop (gap), el relleno es la apertura (peor precio), no el stop.
 * Una sola lógica: el short se evalúa espejando las velas y los precios.
 */
export function stepPosition(pos: Position, candle: Candle, ctx: StepContext, cfg: RulesConfig): Position {
  if (pos.closed) return pos;
  const s = pos.side === 'long' ? 1 : -1;
  const c = s === 1 ? candle : mirrorCandle(candle);
  const stop = s * pos.currentStop;
  const entry = s * pos.entry;
  const tp1 = s * pos.tp1;
  const tp2 = s * pos.tp2;

  const open = { ...pos.open };
  const fills: Fill[] = [...pos.fills];
  let realizedR = pos.realizedR;
  let tp1Done = pos.tp1Done;

  const close = (part: Part, priceM: number, reason: FillReason) => {
    const fraction = open[part];
    if (fraction <= 0) return;
    const r = (fraction * (priceM - entry)) / pos.r;
    fills.push({ t: candle.t, price: s * priceM, fraction, reason, r });
    realizedR += r;
    open[part] = 0;
  };
  const closeAll = (priceM: number, reason: FillReason) => PARTS.forEach((p) => close(p, priceM, reason));

  if (c.l <= stop) {
    closeAll(Math.min(stop, c.o), pos.currentStop === pos.stop ? 'stop' : 'breakeven');
  } else {
    if (!tp1Done && c.h >= tp1) {
      close('tp1', tp1, 'tp1');
      tp1Done = true;
    }
    if (tp1Done && open.tp2 > 0 && c.h >= tp2) close('tp2', tp2, 'tp2');
    if (tp1Done && open.runner > 0 && Number.isFinite(ctx.ema) && c.c < s * ctx.ema) close('runner', c.c, 'trail');
    if (ctx.contextExit) closeAll(c.c, 'context');
    else if (pos.bars + 1 >= cfg.exits.maxHoldBars) closeAll(c.c, 'time');
  }

  const stillOpen = PARTS.some((p) => open[p] > 1e-12);
  const moveToBreakeven = tp1Done && !pos.tp1Done && cfg.exits.breakevenAfterTp1;
  return {
    ...pos,
    currentStop: moveToBreakeven ? pos.entry : pos.currentStop,
    open,
    tp1Done,
    bars: pos.bars + 1,
    realizedR,
    closed: !stillOpen,
    fills,
  };
}

/**
 * Recorre velas cerradas (ascendentes) desde la que sigue a `entryIndex`. Es la base del backtest:
 * la EMA del trailing es causal (el valor en i solo depende de velas <= i), así que equivale a calcularla vela a vela.
 * `contextExit(i)` devuelve un motivo si en la vela i el contexto invalida la operación.
 */
export function simulateTrade(input: {
  spec: TradeSpec;
  candles: readonly Candle[];
  entryIndex: number;
  cfg: RulesConfig;
  contextExit?: (i: number) => string | undefined;
  /** EMA ya calculada sobre los cierres de `candles` (el backtest la comparte entre operaciones para no recalcularla) */
  emaSeries?: readonly number[];
}): Position {
  const { spec, candles, entryIndex, cfg } = input;
  const emaSeries =
    input.emaSeries ??
    ema(
      candles.map((c) => c.c),
      cfg.exits.trailEmaPeriod,
    );
  let pos = openPosition(spec);
  for (let i = entryIndex + 1; i < candles.length && !pos.closed; i++) {
    const reason = input.contextExit?.(i);
    pos = stepPosition(pos, candles[i] as Candle, { ema: emaSeries[i] ?? Number.NaN, ...(reason ? { contextExit: reason } : {}) }, cfg);
  }
  return pos;
}
