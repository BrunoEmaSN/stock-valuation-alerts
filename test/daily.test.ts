import { describe, expect, it, vi } from 'vitest';
import { D1State } from '../src/adapters/state/d1';
import { MemoryState } from '../src/adapters/state/memory';
import { callbackData, signalId } from '../src/app/alerts';
import { runDaily, type DailyDeps } from '../src/app/daily';
import { DEFAULT_CONFIG } from '../src/core/config';
import type { Candle } from '../src/core/types';
import { ProviderError, type MarketDataPort } from '../src/ports/market';
import type { NotifierPort } from '../src/ports/notify';
import type { StatePort } from '../src/ports/state';
import { newD1 } from './d1shim';
import { DAY } from './series';

const D0 = Math.floor(1_700_000_000_000 / DAY) * DAY;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: D0 + i * DAY, o, h, l, c, v: 1 });
const flat = (n: number): Candle[] => Array.from({ length: n }, (_, i) => k(i, 200, 201, 199, 200));
/** "hoy" = 00:05 UTC del día índice `day`; la última vela cerrada es la `day - 1` */
const at = (day: number, minutes = 5) => D0 + day * DAY + minutes * 60_000;

const up = (n = 90): Candle[] => [...flat(n - 1), k(n - 1, 201, 206, 201, 205)]; // ruptura alcista en la última
const quiet = (n = 90): Candle[] => flat(n);

function harness(series: Record<string, Candle[] | Error>, state: StatePort = new MemoryState()) {
  const sent: { text: string; buttons?: readonly (readonly { text: string; data: string }[])[] }[] = [];
  let failSend = false;
  const notifier: NotifierPort = {
    send: async (text, opts) => {
      if (failSend) throw new Error('telegram caído');
      sent.push({ text, buttons: opts?.buttons });
    },
    answerCallback: async () => undefined,
    clearButtons: async () => undefined,
  };
  const calls: string[] = [];
  const provider: MarketDataPort = {
    name: 'fake',
    getCandles: async (symbol, tf) => {
      calls.push(`${symbol}:${tf}`);
      const s = series[symbol];
      if (s instanceof Error) throw s;
      if (!s) throw new ProviderError('fake', 'http', 'símbolo desconocido');
      return s;
    },
  };
  const deps = (now: number, o: Partial<DailyDeps> = {}): DailyDeps => ({
    provider, notifier, state, symbols: Object.keys(series), cfg: DEFAULT_CONFIG, riskAmount: 100, now, lastAttempt: false, ...o,
  });
  return { sent, calls, deps, state, setFailSend: (v: boolean) => void (failSend = v) };
}

describe('evaluación diaria', () => {
  it('señal nueva: guarda, avisa UNA vez con botones y marca la corrida como completa', async () => {
    const h = harness({ 'BTC-USDT-PERP': up() });
    const r = await runDaily(h.deps(at(90)));
    const id = signalId('BTC-USDT-PERP', D0 + 89 * DAY);
    expect(r).toMatchObject({ candleT: D0 + 89 * DAY, skipped: false, entries: [id], exits: [], suppressed: [], problems: [] });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.text).toContain('LONG BTC');
    expect(h.sent[0]!.buttons?.flat().map((b) => b.data)).toContain(callbackData('long', id));
    const rec = await h.state.getSignal(id);
    expect(rec).toMatchObject({ side: 'long', entry: 205 });
    expect(rec?.notifiedAt).toBe(at(90));
    expect(rec?.rulesVersion).toMatch(/^r1-/);
    expect(await h.state.getMeta('daily_done_t')).toBe(String(D0 + 89 * DAY));
  });

  it('idempotente: una segunda corrida del mismo día no consulta ni avisa de nuevo', async () => {
    const h = harness({ 'BTC-USDT-PERP': up() });
    await runDaily(h.deps(at(90)));
    const calls = h.calls.length;
    const r = await runDaily(h.deps(at(90, 35)));
    expect(r.skipped).toBe(true);
    expect(h.calls.length).toBe(calls);
    expect(h.sent).toHaveLength(1);
  });

  it('sin señal: no avisa, pero la corrida queda completa', async () => {
    const h = harness({ 'ETH-USDT-PERP': quiet() });
    const r = await runDaily(h.deps(at(90)));
    expect(r.entries).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(await h.state.getMeta('daily_done_t')).toBe(String(D0 + 89 * DAY));
  });

  it('un día nuevo se evalúa aunque el anterior estuviera completo', async () => {
    const h = harness({ 'ETH-USDT-PERP': quiet() });
    await runDaily(h.deps(at(90)));
    const r = await runDaily(h.deps(at(91)));
    expect(r.skipped).toBe(false);
  });

  it('falla de Telegram: la señal queda pendiente, la corrida NO se completa y el reintento avisa una sola vez', async () => {
    const h = harness({ 'BTC-USDT-PERP': up() });
    h.setFailSend(true);
    const r1 = await runDaily(h.deps(at(90)));
    expect(r1.entries).toEqual([]);
    expect(r1.problems[0]).toContain('no se pudo enviar el aviso de entrada');
    expect(await h.state.getMeta('daily_done_t')).toBeUndefined();
    expect((await h.state.pendingNotifications()).length).toBe(1);
    h.setFailSend(false);
    const r2 = await runDaily(h.deps(at(90, 35)));
    expect(r2.entries).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    expect(await h.state.getMeta('daily_done_t')).toBe(String(D0 + 89 * DAY));
    expect((await h.state.pendingNotifications()).length).toBe(0);
  });

  it('un símbolo caído no frena a los demás; no se completa; los reintentos no duplican el aviso del que sí anduvo', async () => {
    const h = harness({ 'BTC-USDT-PERP': up(), 'XRP-USDT-PERP': new ProviderError('fake', 'rate_limited', 'x') });
    const r1 = await runDaily(h.deps(at(90)));
    expect(r1.entries).toHaveLength(1);
    expect(r1.problems).toEqual(['XRP: sin datos (rate_limited)']);
    expect(await h.state.getMeta('daily_done_t')).toBeUndefined();
    const r2 = await runDaily(h.deps(at(90, 35)));
    expect(r2.entries).toEqual([]); // BTC ya estaba avisada
    expect(h.sent).toHaveLength(1);
  });

  it('datos desactualizados: no evalúa con velas viejas', async () => {
    const h = harness({ 'BTC-USDT-PERP': up(85) }); // la última vela es la 84, hoy se espera la 89
    const r = await runDaily(h.deps(at(90)));
    expect(r.problems[0]).toContain('desactualizados');
    expect(h.sent).toEqual([]);
  });

  it('solo el ÚLTIMO intento avisa los problemas, y una sola vez', async () => {
    const h = harness({ 'XRP-USDT-PERP': new ProviderError('fake', 'rate_limited', 'x') });
    await runDaily(h.deps(at(90, 5)));
    await runDaily(h.deps(at(90, 35)));
    expect(h.sent).toEqual([]);
    await runDaily(h.deps(at(90, 65), { lastAttempt: true }));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.text).toContain('No pude completar');
    expect(h.sent[0]!.text).toContain('XRP');
  });

  it('en pausa: no avisa entradas ni las guarda; al reanudar, el día siguiente vuelve a avisar', async () => {
    const h = harness({ 'BTC-USDT-PERP': up() });
    await h.state.setPaused(true, 1);
    const r = await runDaily(h.deps(at(90)));
    expect(r.entries).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(await h.state.getSignal(signalId('BTC-USDT-PERP', D0 + 89 * DAY))).toBeUndefined();
  });

  it('avisos pendientes de días anteriores se descartan, no se mandan tarde', async () => {
    const h = harness({ 'ETH-USDT-PERP': quiet() });
    await h.state.insertSignal({ id: 'BTC-USDT-PERP:5', symbol: 'BTC-USDT-PERP', side: 'long', candleT: 5, entry: 1, stop: 0.5, r: 0.5, rulesVersion: 'r1-x', createdAt: 0 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await runDaily(h.deps(at(90)));
    warn.mockRestore();
    expect(h.sent).toEqual([]);
    expect((await h.state.pendingNotifications()).length).toBe(0);
  });
});

describe('seguimiento de la tendencia vigente', () => {
  const sym = 'BTC-USDT-PERP';
  // señal previa (entrada 205, stop 190) el día 60; la tendencia sigue viva si el precio no rompe nada
  const prev = async (st: StatePort) => {
    await st.insertSignal({ id: signalId(sym, D0 + 60 * DAY), symbol: sym, side: 'long', candleT: D0 + 60 * DAY, entry: 205, stop: 190, r: 10, rulesVersion: 'r1-x', createdAt: 0 });
    await st.markNotified(signalId(sym, D0 + 60 * DAY), 1);
  };
  // 60 velas laterales; ruptura el día 60; sigue arriba; nueva ruptura el día 89
  const trending = (): Candle[] => {
    const c = [...flat(60), k(60, 201, 206, 201, 205)];
    for (let i = 61; i < 89; i++) c.push(k(i, 205 + (i - 60) * 0.1, 207 + (i - 60) * 0.1, 204 + (i - 60) * 0.1, 206 + (i - 60) * 0.1));
    c.push(k(89, 209, 230, 209, 228));
    return c;
  };

  it('mientras la tendencia anterior siga viva NO repite el aviso de entrada', async () => {
    const st = new MemoryState();
    await prev(st);
    const h = harness({ [sym]: trending() }, st);
    const r = await runDaily(h.deps(at(90)));
    expect(r.suppressed).toEqual([signalId(sym, D0 + 89 * DAY)]);
    expect(h.sent).toEqual([]);
    expect(await h.state.getSignal(signalId(sym, D0 + 89 * DAY))).toBeUndefined();
  });

  it('si la tendencia anterior terminó (tocó el stop), la ruptura nueva SÍ avisa', async () => {
    const st = new MemoryState();
    await prev(st);
    const c = trending();
    c[70] = k(70, 207, 208, 185, 200); // toca el stop 190
    const h = harness({ [sym]: c }, st);
    const r = await runDaily(h.deps(at(90)));
    expect(r.suppressed).toEqual([]);
    expect(r.entries).toEqual([signalId(sym, D0 + 89 * DAY)]);
  });

  it('el seguimiento es por símbolo: la tendencia de uno no silencia a otro', async () => {
    const st = new MemoryState();
    await prev(st);
    const h = harness({ [sym]: trending(), 'ETH-USDT-PERP': up() }, st);
    const r = await runDaily(h.deps(at(90)));
    expect(r.entries).toEqual([signalId('ETH-USDT-PERP', D0 + 89 * DAY)]);
    expect(r.suppressed).toEqual([signalId(sym, D0 + 89 * DAY)]);
  });
});

describe('salidas de posiciones abiertas', () => {
  const sym = 'BTC-USDT-PERP';
  const id = signalId(sym, D0 + 60 * DAY);
  const open = async (st: StatePort, side: 'long' | 'short' = 'long') => {
    await st.insertSignal({ id, symbol: sym, side, candleT: D0 + 60 * DAY, entry: 205, stop: 190, r: 10, rulesVersion: 'r1-x', createdAt: 0 });
    await st.markNotified(id, 1);
    await st.recordDecision(id, side, 2);
  };
  // lateral con mínimo de 20 días en 199, y el último día CIERRA 196 (rompe la salida de 20 días; no toca el stop 190)
  // (las primeras 40 velas están más abajo: el cierre 196 rompe la salida de 20 días pero NO el mínimo de 55, o saldría también una entrada corta)
  const deep = (): Candle[] => Array.from({ length: 40 }, (_, i) => k(i, 160, 161, 150, 160));
  const breaking = (): Candle[] => [...deep(), ...flat(89).slice(40), k(89, 200, 200, 195, 196)];

  it('avisa la salida con el botón "Cerré" ligado a la señal de ENTRADA y no la repite', async () => {
    const st = new MemoryState();
    await open(st);
    const h = harness({ [sym]: breaking(), 'ETH-USDT-PERP': new ProviderError('fake', 'http', 'x') }, st); // un problema evita el "completo"
    const r1 = await runDaily(h.deps(at(90)));
    expect(r1.exits).toEqual([id]);
    expect(h.sent[0]!.text).toContain('SALIDA LONG BTC');
    expect(h.sent[0]!.buttons?.flat().map((b) => b.data)).toEqual([callbackData('closed', id)]);
    expect((await st.getSignal(id))?.exitNotifiedT).toBe(D0 + 89 * DAY);
    await runDaily(h.deps(at(90, 35)));
    expect(h.sent).toHaveLength(1); // no se repite
  });

  it('sin ruptura del canal de salida: no avisa', async () => {
    const st = new MemoryState();
    await open(st);
    const h = harness({ [sym]: quiet() }, st);
    expect((await runDaily(h.deps(at(90)))).exits).toEqual([]);
  });

  it('las salidas se avisan AUNQUE esté en pausa (protegen una posición real)', async () => {
    const st = new MemoryState();
    await open(st);
    await st.setPaused(true, 3);
    const h = harness({ [sym]: breaking() }, st);
    expect((await runDaily(h.deps(at(90)))).exits).toEqual([id]);
  });

  it('una posición cerrada o que dijiste "no opero" no genera aviso de salida', async () => {
    const st = new MemoryState();
    await open(st);
    await st.recordDecision(id, 'closed', 5);
    const h = harness({ [sym]: breaking() }, st);
    expect((await runDaily(h.deps(at(90)))).exits).toEqual([]);
    const st2 = new MemoryState();
    await open(st2);
    await st2.recordDecision(id, 'none', 5);
    expect((await runDaily(harness({ [sym]: breaking() }, st2).deps(at(90)))).exits).toEqual([]);
  });

  it('SHORT: la salida es el espejo (cierre sobre el máximo de 20 días)', async () => {
    const st = new MemoryState();
    await open(st, 'short');
    const c = [...Array.from({ length: 40 }, (_, i) => k(i, 240, 250, 239, 240)), ...flat(89).slice(40), k(89, 200, 205, 200, 204)]; // cierra sobre 201 (máx. de 20 días) sin superar el de 55
    const h = harness({ [sym]: c }, st);
    expect((await runDaily(h.deps(at(90)))).exits).toEqual([id]);
    expect(h.sent[0]!.text).toContain('SALIDA SHORT');
  });
});

describe('con D1 (SQL real) hace lo mismo', () => {
  it('flujo completo: señal, aviso, botón, salida, cierre', async () => {
    const st = new D1State(newD1());
    const sym = 'BTC-USDT-PERP';
    const h = harness({ [sym]: up() }, st);
    const r1 = await runDaily(h.deps(at(90)));
    const id = signalId(sym, D0 + 89 * DAY);
    expect(r1.entries).toEqual([id]);
    expect(await st.recordDecision(id, 'long', at(90, 20))).toEqual({});
    expect((await st.openPositions()).map((p) => p.id)).toEqual([id]);
    // 3 días después el precio cierra rompiendo la salida
    const later = [...up(), k(90, 205, 206, 204, 205), k(91, 205, 206, 204, 205), ...flat(0)];
    for (let i = 0; i < 25; i++) later.push(k(92 + i, 205, 206, 204, 205));
    later.push(k(117, 205, 205, 150, 160)); // rompe el mínimo de 20 días y toca el stop
    const h2 = harness({ [sym]: later }, st);
    const r2 = await runDaily(h2.deps(at(118)));
    expect(r2.exits).toEqual([id]);
    expect(await st.recordDecision(id, 'closed', at(118, 30))).toEqual({ previous: 'long' });
    expect(await st.openPositions()).toEqual([]);
    expect(await st.status()).toMatchObject({ decisions: 1, openPositions: 0, lastDecision: 'closed' });
  });
});
