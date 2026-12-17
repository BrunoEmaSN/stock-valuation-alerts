import type { Verdict } from '../../core/valuation/evaluate';
import type { ValuationSnapshot } from '../../core/valuation/snapshot';
import { snapshotSchema, type ValuationStorePort } from '../../ports/valuation';
import type { D1Like } from './d1';

const VERDICTS: readonly Verdict[] = ['barata', 'normal', 'cara', 'sin_datos'];

/** Fichas y categorías en D1. Consultas parametrizadas; las fichas se validan con zod también al leerlas. */
export class D1ValuationStore implements ValuationStorePort {
  constructor(private readonly db: D1Like) {}

  async replaceSnapshots(snapshots: readonly ValuationSnapshot[], now: number): Promise<void> {
    // Se insertan/actualizan primero y recién después se borran las que sobran: si algo falla a mitad, no se pierde nada.
    for (const s of snapshots) {
      await this.db
        .prepare('INSERT INTO valuation_snapshots (ticker, json, received_at) VALUES (?, ?, ?) ON CONFLICT(ticker) DO UPDATE SET json = excluded.json, received_at = excluded.received_at')
        .bind(s.ticker, JSON.stringify(s), now)
        .run();
    }
    const keep = snapshots.map((s) => s.ticker);
    const placeholders = keep.map(() => '?').join(', ');
    await this.db.prepare(`DELETE FROM valuation_snapshots WHERE ticker NOT IN (${placeholders})`).bind(...keep).run();
    await this.db.prepare(`DELETE FROM valuation_verdicts WHERE ticker NOT IN (${placeholders})`).bind(...keep).run();
  }

  async listSnapshots(): Promise<ValuationSnapshot[]> {
    const { results } = await this.db.prepare('SELECT ticker, json FROM valuation_snapshots ORDER BY ticker').all<{ ticker: string; json: string }>();
    const out: ValuationSnapshot[] = [];
    for (const r of results) {
      const parsed = snapshotSchema.safeParse(JSON.parse(r.json));
      if (parsed.success) out.push(parsed.data);
      else console.error(`Ficha inválida en la base, se ignora: ${r.ticker}`);
    }
    return out;
  }

  async verdicts(): Promise<Map<string, Verdict>> {
    const { results } = await this.db.prepare('SELECT ticker, verdict FROM valuation_verdicts').all<{ ticker: string; verdict: string }>();
    return new Map(results.filter((r) => (VERDICTS as readonly string[]).includes(r.verdict)).map((r) => [r.ticker, r.verdict as Verdict]));
  }

  async setVerdict(ticker: string, verdict: Verdict, now: number): Promise<void> {
    await this.db
      .prepare('INSERT INTO valuation_verdicts (ticker, verdict, changed_at) VALUES (?, ?, ?) ON CONFLICT(ticker) DO UPDATE SET verdict = excluded.verdict, changed_at = excluded.changed_at')
      .bind(ticker, verdict, now)
      .run();
  }

  async getMeta(key: string): Promise<string | undefined> {
    const r = await this.db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>();
    return r?.value;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
  }
}

export class MemoryValuationStore implements ValuationStorePort {
  private snaps = new Map<string, ValuationSnapshot>();
  private verd = new Map<string, Verdict>();
  private meta = new Map<string, string>();

  async replaceSnapshots(snapshots: readonly ValuationSnapshot[], _now?: number): Promise<void> {
    const keep = new Set(snapshots.map((s) => s.ticker));
    this.snaps = new Map(snapshots.map((s) => [s.ticker, structuredClone(s)]));
    for (const t of [...this.verd.keys()]) if (!keep.has(t)) this.verd.delete(t);
  }
  async listSnapshots(): Promise<ValuationSnapshot[]> {
    return [...this.snaps.values()].sort((a, b) => (a.ticker < b.ticker ? -1 : 1)).map((s) => structuredClone(s));
  }
  async verdicts(): Promise<Map<string, Verdict>> {
    return new Map(this.verd);
  }
  async setVerdict(ticker: string, verdict: Verdict, _now?: number): Promise<void> {
    this.verd.set(ticker, verdict);
  }
  async getMeta(key: string): Promise<string | undefined> {
    return this.meta.get(key);
  }
  async setMeta(key: string, value: string): Promise<void> {
    this.meta.set(key, value);
  }
}
