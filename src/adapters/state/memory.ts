import type { Decision, NewSignal, SignalRecord, StatePort, StateStatus } from '../../ports/state';

/** Implementación en memoria: para pruebas y desarrollo. NO persiste (en un Worker se pierde en cada reinicio): producción usa D1. */
export class MemoryState implements StatePort {
  private paused = false;
  private readonly signals = new Map<string, SignalRecord>();
  private readonly meta = new Map<string, string>();

  async isPaused() {
    return this.paused;
  }
  async setPaused(paused: boolean, _now?: number) {
    this.paused = paused;
  }

  async insertSignal(s: NewSignal) {
    if (this.signals.has(s.id)) return false;
    this.signals.set(s.id, { ...s });
    return true;
  }
  async getSignal(id: string) {
    const r = this.signals.get(id);
    return r ? { ...r } : undefined;
  }
  async markNotified(id: string, now: number) {
    const r = this.signals.get(id);
    if (r) r.notifiedAt = now;
  }
  async latestSignalBefore(symbol: string, beforeT: number) {
    const list = [...this.signals.values()].filter((s) => s.symbol === symbol && s.candleT < beforeT).sort((a, b) => b.candleT - a.candleT);
    return list[0] ? { ...list[0] } : undefined;
  }
  async pendingNotifications() {
    return [...this.signals.values()].filter((s) => s.notifiedAt === undefined).map((s) => ({ ...s }));
  }
  async openPositions() {
    return [...this.signals.values()].filter((s) => (s.decision === 'long' || s.decision === 'short') && s.closedAt === undefined).map((s) => ({ ...s }));
  }
  async markExitNotified(id: string, candleT: number) {
    const r = this.signals.get(id);
    if (r) r.exitNotifiedT = candleT;
  }

  async recordDecision(signalId: string, decision: Decision, now: number) {
    const r = this.signals.get(signalId);
    if (!r) return { unknown: true };
    if (decision === 'closed') {
      const previous: Decision | undefined = r.closedAt !== undefined ? 'closed' : r.decision;
      r.closedAt ??= now;
      return previous ? { previous } : {};
    }
    const previous = r.decision;
    r.decision = decision;
    r.decidedAt = now;
    return previous ? { previous } : {};
  }

  async status(): Promise<StateStatus> {
    const all = [...this.signals.values()];
    const touched = all.filter((s) => s.decidedAt !== undefined || s.closedAt !== undefined);
    const stamp = (s: SignalRecord) => Math.max(s.decidedAt ?? 0, s.closedAt ?? 0);
    const last = touched.sort((a, b) => stamp(b) - stamp(a))[0];
    const lastDaily = this.meta.get('daily_done_t');
    return {
      paused: this.paused,
      decisions: all.filter((s) => s.decision !== undefined).length,
      openPositions: (await this.openPositions()).length,
      ...(last ? { lastSignalId: last.id, lastDecision: (last.closedAt !== undefined && last.closedAt >= (last.decidedAt ?? 0) ? 'closed' : last.decision) as Decision } : {}),
      ...(lastDaily ? { lastDailyT: Number(lastDaily) } : {}),
    };
  }

  async getMeta(key: string) {
    return this.meta.get(key);
  }
  async setMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
}
