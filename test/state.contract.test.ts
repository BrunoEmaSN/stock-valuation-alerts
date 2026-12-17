import { describe, expect, it } from 'vitest';
import { D1State } from '../src/adapters/state/d1';
import { MemoryState } from '../src/adapters/state/memory';
import type { NewSignal, StatePort } from '../src/ports/state';
import { newD1 } from './d1shim';

const sig = (id: string, o: Partial<NewSignal> = {}): NewSignal => {
  const [symbol, t] = id.split(':') as [string, string];
  return { id, symbol, side: 'long', candleT: Number(t), entry: 100, stop: 90, r: 10, rulesVersion: 'r1-x', createdAt: 5, ...o };
};

// El mismo contrato se ejecuta contra la implementación en memoria y contra D1 (SQL real): si divergen, falla.
describe.each([
  ['memoria', (): StatePort => new MemoryState()],
  ['D1 (SQLite real)', (): StatePort => new D1State(newD1())],
])('contrato de StatePort · %s', (_name, make) => {
  it('pausa: por defecto activo; se puede pausar y reanudar', async () => {
    const s = make();
    expect(await s.isPaused()).toBe(false);
    await s.setPaused(true, 1);
    expect(await s.isPaused()).toBe(true);
    await s.setPaused(false, 2);
    expect(await s.isPaused()).toBe(false);
  });

  it('insertSignal es idempotente: la segunda vez devuelve false y no pisa nada', async () => {
    const s = make();
    expect(await s.insertSignal(sig('BTC-USDT-PERP:1000'))).toBe(true);
    await s.markNotified('BTC-USDT-PERP:1000', 9);
    expect(await s.insertSignal(sig('BTC-USDT-PERP:1000', { entry: 555 }))).toBe(false);
    const r = await s.getSignal('BTC-USDT-PERP:1000');
    expect(r).toMatchObject({ entry: 100, stop: 90, r: 10, rulesVersion: 'r1-x', side: 'long', notifiedAt: 9 });
    expect(r?.decision).toBeUndefined();
    expect(await s.getSignal('NO:1')).toBeUndefined();
  });

  it('pendientes: solo las no avisadas', async () => {
    const s = make();
    await s.insertSignal(sig('A:1'));
    await s.insertSignal(sig('B:2'));
    await s.markNotified('A:1', 3);
    expect((await s.pendingNotifications()).map((x) => x.id)).toEqual(['B:2']);
  });

  it('latestSignalBefore: la más reciente del símbolo con vela estrictamente anterior', async () => {
    const s = make();
    await s.insertSignal(sig('BTC:100'));
    await s.insertSignal(sig('BTC:300'));
    await s.insertSignal(sig('ETH:200'));
    expect((await s.latestSignalBefore('BTC', 1000))?.id).toBe('BTC:300');
    expect((await s.latestSignalBefore('BTC', 300))?.id).toBe('BTC:100'); // estricto
    expect(await s.latestSignalBefore('BTC', 100)).toBeUndefined();
    expect(await s.latestSignalBefore('XRP', 1000)).toBeUndefined();
  });

  it('decisión: guarda, devuelve la anterior y es idempotente; señal inexistente => unknown', async () => {
    const s = make();
    await s.insertSignal(sig('BTC:1'));
    expect(await s.recordDecision('BTC:1', 'long', 10)).toEqual({});
    expect(await s.recordDecision('BTC:1', 'long', 11)).toEqual({ previous: 'long' });
    expect(await s.recordDecision('BTC:1', 'none', 12)).toEqual({ previous: 'long' });
    expect((await s.getSignal('BTC:1'))?.decision).toBe('none');
    expect(await s.recordDecision('NOPE:1', 'long', 13)).toEqual({ unknown: true });
    expect(await s.getSignal('NOPE:1')).toBeUndefined();
  });

  it('posiciones abiertas: long/short sin cerrar; "no opero" y cerradas no cuentan', async () => {
    const s = make();
    for (const id of ['A:1', 'B:2', 'C:3', 'D:4']) await s.insertSignal(sig(id));
    await s.recordDecision('A:1', 'long', 10);
    await s.recordDecision('B:2', 'short', 11);
    await s.recordDecision('C:3', 'none', 12);
    // D:4 sin respuesta
    expect((await s.openPositions()).map((x) => x.id).sort()).toEqual(['A:1', 'B:2']);
    expect(await s.recordDecision('A:1', 'closed', 20)).toEqual({ previous: 'long' });
    expect(await s.recordDecision('A:1', 'closed', 21)).toEqual({ previous: 'closed' }); // doble toque
    expect((await s.getSignal('A:1'))?.closedAt).toBe(20); // conserva el primer cierre
    expect((await s.openPositions()).map((x) => x.id)).toEqual(['B:2']);
  });

  it('aviso de salida: se registra la vela para no repetirlo', async () => {
    const s = make();
    await s.insertSignal(sig('A:1'));
    await s.markExitNotified('A:1', 777);
    expect((await s.getSignal('A:1'))?.exitNotifiedT).toBe(777);
  });

  it('status: cuenta decisiones y posiciones abiertas, última decisión (incluye el cierre) y última corrida diaria', async () => {
    const s = make();
    expect(await s.status()).toEqual({ paused: false, decisions: 0, openPositions: 0 });
    await s.insertSignal(sig('A:1'));
    await s.insertSignal(sig('B:2'));
    await s.recordDecision('A:1', 'long', 10);
    await s.recordDecision('B:2', 'none', 11);
    expect(await s.status()).toMatchObject({ decisions: 2, openPositions: 1, lastSignalId: 'B:2', lastDecision: 'none' });
    await s.recordDecision('A:1', 'closed', 12);
    await s.setMeta('daily_done_t', '86400000');
    await s.setPaused(true, 13);
    expect(await s.status()).toEqual({ paused: true, decisions: 2, openPositions: 0, lastSignalId: 'A:1', lastDecision: 'closed', lastDailyT: 86400000 });
  });

  it('meta: leer lo inexistente da undefined; escribir dos veces conserva el último valor', async () => {
    const s = make();
    expect(await s.getMeta('k')).toBeUndefined();
    await s.setMeta('k', 'a');
    await s.setMeta('k', 'b');
    expect(await s.getMeta('k')).toBe('b');
  });
});

describe('D1: el SQL no se deja inyectar', () => {
  it('un símbolo con comillas se guarda como dato, no como SQL', async () => {
    const s = new D1State(newD1());
    const evil = "X'); DROP TABLE signals; --";
    await s.insertSignal(sig(`${evil}:5`, { symbol: evil }));
    expect((await s.getSignal(`${evil}:5`))?.symbol).toBe(evil);
    expect(await s.status()).toMatchObject({ paused: false });
  });
  it('el esquema rechaza lados inválidos', async () => {
    const s = new D1State(newD1());
    await expect(s.insertSignal(sig('A:1', { side: 'sideways' as never }))).rejects.toThrow();
  });
});
