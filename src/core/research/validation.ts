import { DEFAULT_BACKTEST, type BacktestOptions } from '../backtest/engine';
import type { RulesConfig } from '../config';
import type { Candle, Side } from '../types';
import { clusterBootstrapMean, type BootCI } from './bootstrap';
import { closeAt, fundingCostR, fundingCovers, type FundingEvent } from './funding';
import { runSeries, type SeriesExits } from './series';
import { donchian, randomStrategy } from './strategies';
import { withLiquidityGate } from './universe';

const DAY = 86_400_000;
/** Sin objetivos: seguimiento de tendencia puro (el 100 % corre hasta la regla de salida o el stop). */
const TREND_EXITS: SeriesExits = { tp1R: 1e9, tp2R: 1e9, fractions: { tp1: 0, tp2: 0, runner: 1 } };

export interface SymbolRun {
  symbol: string;
  status: 'Trading' | 'Closed';
  /** momento de la baja (ms); 0 si sigue operando */
  deliveryMs: number;
  candles: readonly Candle[];
  /** undefined = no se bajó el funding de este símbolo */
  funding?: readonly FundingEvent[];
}

export interface ValTrade {
  symbol: string;
  status: 'Trading' | 'Closed';
  side: Side;
  /** instante de entrada = cierre de la vela de la señal */
  entryT: number;
  exitT: number;
  /** R neto de comisiones y slippage, SIN funding */
  netR: number;
  /** costo de funding en R (positivo = pagó); NaN si no hay cobertura */
  fundingR: number;
  covered: boolean;
  /** cerrada a la fuerza porque el contrato fue dado de baja con la posición abierta */
  forced: boolean;
}

export interface ValidationOpts {
  /** primera vela en la que se puede decidir (después del calentamiento) */
  fromT: number;
  cfg: RulesConfig;
  gateUsd: number;
  gateDays: number;
  bt?: BacktestOptions;
  /** 'rule' = la estrategia; 'random' = entradas al azar con el mismo stop y la misma salida (nulo) */
  entries?: 'rule' | 'random';
  seed?: number;
  /** probabilidad de entrada por vela en el nulo */
  randomP?: number;
}

/**
 * Corre la estrategia de tendencia de `cfg.trend` sobre cada símbolo con la compuerta de liquidez causal y calcula el costo de
 * funding de cada operación. Cada símbolo es independiente (una posición a la vez por símbolo). Las operaciones abiertas al
 * final de los datos se descartan en contratos vivos (se cerrarían con información futura) y se CIERRAN en el último dato en
 * los dados de baja (la baja es un hecho, no un corte de datos).
 */
export function runValidation(symbols: readonly SymbolRun[], o: ValidationOpts): ValTrade[] {
  const t = o.cfg.trend;
  const cfg: RulesConfig = { ...o.cfg, exits: { ...o.cfg.exits, maxHoldBars: 1_000_000 } };
  const out: ValTrade[] = [];
  for (const s of symbols) {
    const c = s.candles;
    if (c.length === 0) continue;
    const rule = donchian(c, { entry: t.entryPeriod, exit: t.exitPeriod, stopAtr: t.stopAtr, longOnly: t.longOnly });
    const base =
      o.entries === 'random'
        ? randomStrategy({ p: o.randomP ?? 0.03, stopAtr: t.stopAtr, seed: o.seed ?? 1, mode: 'random' })
        : rule.strategy;
    const res = runSeries({
      name: 'tendencia',
      candles: c,
      tf: '1d',
      fromT: o.fromT,
      toT: (c[c.length - 1] as Candle).t + DAY,
      strategy: withLiquidityGate(base, o.gateUsd, o.gateDays),
      exitRule: rule.exitRule,
      exits: TREND_EXITS,
      atrPeriod: t.atrPeriod,
      cfg,
      bt: o.bt ?? DEFAULT_BACKTEST,
    });
    const priceAt = closeAt(c);
    const all = [...res.trades.map((x) => ({ x, forced: false })), ...(s.status === 'Closed' && res.openAtEnd ? [{ x: res.openAtEnd, forced: true }] : [])];
    for (const { x, forced } of all) {
      const entryT = x.signalT + DAY;
      const exitClose = x.exitT + DAY;
      const fundEnd = s.deliveryMs > 0 ? Math.min(exitClose, s.deliveryMs) : exitClose;
      const covered = s.funding !== undefined && fundingCovers(s.funding, entryT, fundEnd);
      out.push({
        symbol: s.symbol,
        status: s.status,
        side: x.side,
        entryT,
        exitT: exitClose,
        netR: x.netR,
        covered,
        forced,
        fundingR: covered && s.funding ? fundingCostR({ side: x.side, entryT, exitT: fundEnd, r: x.r, events: s.funding, priceAt }) : Number.NaN,
      });
    }
  }
  return out;
}

export type UncoveredMode = 'excluir' | 'cero';

/** R neto con funding de una operación; NaN si hay que excluirla (sin cobertura en modo 'excluir'). */
export function netWithFunding(t: ValTrade, mode: UncoveredMode): number {
  if (t.covered) return t.netR - t.fundingR;
  return mode === 'cero' ? t.netR : Number.NaN;
}

export interface Dist {
  n: number;
  mean: number;
  median: number;
  total: number;
  winRate: number;
  /** media sin el 1 % de mejores operaciones (al menos 1 si n >= 1) */
  meanWithoutTop1pct: number;
}

export function dist(xs: readonly number[]): Dist {
  const v = xs.filter((x) => Number.isFinite(x));
  const n = v.length;
  if (n === 0) return { n: 0, mean: Number.NaN, median: Number.NaN, total: 0, winRate: Number.NaN, meanWithoutTop1pct: Number.NaN };
  const s = [...v].sort((a, b) => a - b);
  const total = v.reduce((a, b) => a + b, 0);
  const drop = Math.max(1, Math.ceil(n * 0.01));
  const rest = s.slice(0, Math.max(0, n - drop));
  return {
    n,
    mean: total / n,
    median: n % 2 ? (s[(n - 1) / 2] as number) : ((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2,
    total,
    winRate: v.filter((x) => x > 0).length / n,
    meanWithoutTop1pct: rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : Number.NaN,
  };
}

const bySymbol = (t: readonly ValTrade[], mode: UncoveredMode): Map<string, number[]> => {
  const m = new Map<string, number[]>();
  for (const x of t) {
    const v = netWithFunding(x, mode);
    if (!Number.isFinite(v)) continue;
    (m.get(x.symbol) ?? m.set(x.symbol, []).get(x.symbol)!).push(v);
  }
  return m;
};

export interface CriteriaResult {
  mode: UncoveredMode;
  s1: { pass: boolean; ci: BootCI };
  s2: { pass: boolean; share: number; symbols: number; positive: number };
  s3: { pass: boolean; yearsPositive: number; years: Record<number, { n: number; mean: number }> };
  /** S1, S2 y S3 a la vez */
  all: boolean;
}

export interface CriteriaOpts {
  /** años calendario evaluados en S3 (por fecha de entrada) */
  years: readonly number[];
  minTradesPerSymbol: number;
  minYearsPositive: number;
  minShare: number;
  reps?: number;
  seed?: number;
}

/** Valores del protocolo (`docs/protocolo-validacion.md`). No se tocan después de ver resultados. */
export const PROTOCOL_CRITERIA: CriteriaOpts = { years: [2021, 2022, 2023, 2024, 2025], minTradesPerSymbol: 5, minYearsPositive: 3, minShare: 0.5, reps: 5000, seed: 1 };

/** Evalúa S1-S3 del protocolo sobre las operaciones dadas (la muestra fresca). */
export function evaluateCriteria(trades: readonly ValTrade[], mode: UncoveredMode, o: CriteriaOpts = PROTOCOL_CRITERIA): CriteriaResult {
  const groups = bySymbol(trades, mode);
  const ci = clusterBootstrapMean([...groups.values()], o.reps ?? 5000, o.seed ?? 1);
  const s1 = { pass: ci.n > 0 && ci.mean > 0 && ci.lo > 0, ci };

  const eligible = [...groups.values()].filter((g) => g.length >= o.minTradesPerSymbol);
  const positive = eligible.filter((g) => g.reduce((a, b) => a + b, 0) > 0).length;
  const share = eligible.length ? positive / eligible.length : 0;
  const s2 = { pass: eligible.length > 0 && share >= o.minShare, share, symbols: eligible.length, positive };

  const years: Record<number, { n: number; mean: number }> = {};
  let yearsPositive = 0;
  for (const y of o.years) {
    const xs = trades.filter((x) => new Date(x.entryT).getUTCFullYear() === y).map((x) => netWithFunding(x, mode)).filter(Number.isFinite);
    const d = dist(xs);
    years[y] = { n: d.n, mean: d.mean };
    if (d.n > 0 && d.mean > 0) yearsPositive++;
  }
  const s3 = { pass: yearsPositive >= o.minYearsPositive, yearsPositive, years };
  return { mode, s1, s2, s3, all: s1.pass && s2.pass && s3.pass };
}

/** Veredicto del protocolo: los tres criterios deben cumplirse suponiendo funding 0 en lo no cubierto Y excluyéndolo. */
export function verdict(trades: readonly ValTrade[], o: CriteriaOpts = PROTOCOL_CRITERIA): { validated: boolean; excluding: CriteriaResult; zeroing: CriteriaResult } {
  const excluding = evaluateCriteria(trades, 'excluir', o);
  const zeroing = evaluateCriteria(trades, 'cero', o);
  return { validated: excluding.all && zeroing.all, excluding, zeroing };
}
