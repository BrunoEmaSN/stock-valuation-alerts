import type { Decision, NewSignal, SignalRecord, StatePort, StateStatus } from '../../ports/state';

/** Lo mínimo de D1 que usamos; `D1Database` de Cloudflare lo cumple y los tests usan SQLite real (`node:sqlite`) detrás de la misma forma. */
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes?: number } }>;
}
export interface D1Like {
  prepare(sql: string): D1StatementLike;
}

interface Row {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  candle_t: number;
  entry: number;
  stop: number;
  r: number;
  rules_version: string;
  created_at: number;
  notified_at: number | null;
  decision: 'long' | 'short' | 'none' | null;
  decided_at: number | null;
  closed_at: number | null;
  exit_notified_t: number | null;
}

const toRecord = (r: Row): SignalRecord => ({
  id: r.id,
  symbol: r.symbol,
  side: r.side,
  candleT: r.candle_t,
  entry: r.entry,
  stop: r.stop,
  r: r.r,
  rulesVersion: r.rules_version,
  createdAt: r.created_at,
  ...(r.notified_at !== null ? { notifiedAt: r.notified_at } : {}),
  ...(r.decision !== null ? { decision: r.decision } : {}),
  ...(r.decided_at !== null ? { decidedAt: r.decided_at } : {}),
  ...(r.closed_at !== null ? { closedAt: r.closed_at } : {}),
  ...(r.exit_notified_t !== null ? { exitNotifiedT: r.exit_notified_t } : {}),
});

/** Estado en D1. Todas las consultas son parametrizadas (nada de concatenar valores en el SQL). */
export class D1State implements StatePort {
  constructor(private readonly db: D1Like) {}

  private async rows(sql: string, ...v: unknown[]): Promise<SignalRecord[]> {
    const { results } = await this.db.prepare(sql).bind(...v).all<Row>();
    return results.map(toRecord);
  }

  async getMeta(key: string) {
    const r = await this.db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>();
    return r?.value;
  }
  async setMeta(key: string, value: string) {
    await this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
  }

  async isPaused() {
    return (await this.getMeta('paused')) === '1';
  }
  async setPaused(paused: boolean) {
    await this.setMeta('paused', paused ? '1' : '0');
  }

  async insertSignal(s: NewSignal) {
    const res = await this.db
      .prepare('INSERT INTO signals (id, symbol, side, candle_t, entry, stop, r, rules_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(s.id, s.symbol, s.side, s.candleT, s.entry, s.stop, s.r, s.rulesVersion, s.createdAt)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }
  async getSignal(id: string) {
    return (await this.rows('SELECT * FROM signals WHERE id = ?', id))[0];
  }
  async markNotified(id: string, now: number) {
    await this.db.prepare('UPDATE signals SET notified_at = ? WHERE id = ?').bind(now, id).run();
  }
  async latestSignalBefore(symbol: string, beforeT: number) {
    return (await this.rows('SELECT * FROM signals WHERE symbol = ? AND candle_t < ? ORDER BY candle_t DESC LIMIT 1', symbol, beforeT))[0];
  }
  async pendingNotifications() {
    return this.rows('SELECT * FROM signals WHERE notified_at IS NULL');
  }
  async openPositions() {
    return this.rows("SELECT * FROM signals WHERE decision IN ('long', 'short') AND closed_at IS NULL");
  }
  async markExitNotified(id: string, candleT: number) {
    await this.db.prepare('UPDATE signals SET exit_notified_t = ? WHERE id = ?').bind(candleT, id).run();
  }

  async recordDecision(signalId: string, decision: Decision, now: number) {
    const cur = await this.getSignal(signalId);
    if (!cur) return { unknown: true };
    if (decision === 'closed') {
      const previous: Decision | undefined = cur.closedAt !== undefined ? 'closed' : cur.decision;
      await this.db.prepare('UPDATE signals SET closed_at = COALESCE(closed_at, ?) WHERE id = ?').bind(now, signalId).run();
      return previous ? { previous } : {};
    }
    await this.db.prepare('UPDATE signals SET decision = ?, decided_at = ? WHERE id = ?').bind(decision, now, signalId).run();
    return cur.decision ? { previous: cur.decision } : {};
  }

  async status(): Promise<StateStatus> {
    const [paused, counts, last, daily] = await Promise.all([
      this.isPaused(),
      this.db
        .prepare("SELECT COUNT(decision) AS decisions, COALESCE(SUM(decision IN ('long', 'short') AND closed_at IS NULL), 0) AS open FROM signals")
        .first<{ decisions: number; open: number }>(),
      this.db
        .prepare(
          `SELECT id, CASE WHEN closed_at IS NOT NULL AND closed_at >= COALESCE(decided_at, 0) THEN 'closed' ELSE decision END AS d
           FROM signals WHERE decided_at IS NOT NULL OR closed_at IS NOT NULL
           ORDER BY MAX(COALESCE(decided_at, 0), COALESCE(closed_at, 0)) DESC LIMIT 1`,
        )
        .first<{ id: string; d: Decision }>(),
      this.getMeta('daily_done_t'),
    ]);
    return {
      paused,
      decisions: counts?.decisions ?? 0,
      openPositions: counts?.open ?? 0,
      ...(last ? { lastSignalId: last.id, lastDecision: last.d } : {}),
      ...(daily ? { lastDailyT: Number(daily) } : {}),
    };
  }
}
