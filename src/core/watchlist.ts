/**
 * Lista de seguimiento y cartera (spec §2 y §7): valida tamaños y arma qué acciones son "completas" (con números en el
 * mensaje) y cuáles "solo categoría". Puro. Los errores van por Telegram; nunca se escriben en los registros, porque
 * pueden nombrar tickers de la cartera.
 */
import type { AlertsConfig } from './config';
import type { WatchEntry } from './valuation/point';

export type Tier = 'full' | 'category';

export interface PlannedEntry {
  entry: WatchEntry;
  tier: Tier;
  inPortfolio: boolean;
}

export type PlanError =
  | { kind: 'too_few'; count: number; min: number }
  | { kind: 'too_many'; count: number; max: number }
  | { kind: 'duplicate'; ticker: string }
  | { kind: 'portfolio_not_in_list'; ticker: string }
  | { kind: 'portfolio_too_big'; count: number; max: number };

export type Plan = { ok: true; entries: PlannedEntry[] } | { ok: false; errors: PlanError[] };

/** Tickers de la cartera desde el secreto `PORTFOLIO` ("KO, YPF"): mayúsculas, sin vacíos ni repetidos. */
export function parsePortfolio(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const t of (raw ?? '').split(',')) {
    const x = t.trim().toUpperCase();
    if (x && !out.includes(x)) out.push(x);
  }
  return out;
}

/**
 * Orden: primero las de la cartera, después el orden de la lista. Las primeras `maxFull` son completas; el resto, solo
 * categoría. Cualquier problema = error explícito y no se evalúa ninguna (nada a medias).
 */
export function planWatchlist(list: readonly WatchEntry[], portfolio: readonly string[], cfg: AlertsConfig): Plan {
  const errors: PlanError[] = [];
  if (list.length < cfg.minWatch) errors.push({ kind: 'too_few', count: list.length, min: cfg.minWatch });
  if (list.length > cfg.maxWatch) errors.push({ kind: 'too_many', count: list.length, max: cfg.maxWatch });
  const seen = new Set<string>();
  for (const e of list) {
    if (seen.has(e.ticker)) errors.push({ kind: 'duplicate', ticker: e.ticker });
    seen.add(e.ticker);
  }
  for (const t of portfolio) if (!seen.has(t)) errors.push({ kind: 'portfolio_not_in_list', ticker: t });
  if (portfolio.length > cfg.maxFull) errors.push({ kind: 'portfolio_too_big', count: portfolio.length, max: cfg.maxFull });
  if (errors.length) return { ok: false, errors };

  const owned = new Set(portfolio);
  const ordered = [...list.filter((e) => owned.has(e.ticker)), ...list.filter((e) => !owned.has(e.ticker))];
  return {
    ok: true,
    entries: ordered.map((entry, i) => ({ entry, tier: i < cfg.maxFull ? 'full' : 'category', inPortfolio: owned.has(entry.ticker) })),
  };
}
