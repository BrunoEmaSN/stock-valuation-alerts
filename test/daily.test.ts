import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptJson, encryptJson, newStateKey } from '../src/adapters/state/crypto';
import { FileStateStore, type Fichas } from '../src/adapters/state/files';
import { runDaily, type DailyDeps, type StateStore } from '../src/app/daily';
import type { RunState } from '../src/core/alerts/decide';
import { ALERTS_CONFIG, VALUATION_CONFIG } from '../src/core/config';
import type { NotifierPort, SendOptions } from '../src/ports/notify';
import { ProviderError } from '../src/ports/errors';
import { asFacts, entry, makeCloses, makeFacts } from './valuation.fixtures';

const KEY = newStateKey();

describe('cifrado del estado privado', () => {
  it('ida y vuelta; cada cifrado es distinto (iv al azar) y no deja ver el contenido', async () => {
    const v = { lastMessageDay: '2026-12-14', buttonMessages: [{ messageId: 1, sentAt: 2 }] };
    const a = await encryptJson(v, KEY);
    const b = await encryptJson(v, KEY);
    expect(a).not.toBe(b);
    expect(a).not.toContain('2026-12-14');
    expect(await decryptJson(a, KEY)).toEqual(v);
  });
  it('clave equivocada, archivo alterado o clave mal formada: error explícito', async () => {
    const a = await encryptJson({ x: 1 }, KEY);
    await expect(decryptJson(a, newStateKey())).rejects.toThrow(/no se pudo descifrar/);
    const tampered = a.slice(0, -4) + (a.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await expect(decryptJson(tampered, KEY)).rejects.toThrow(/no se pudo descifrar/);
    await expect(decryptJson('xx', KEY)).rejects.toThrow(/formato desconocido/);
    await expect(encryptJson({}, btoa('corta'))).rejects.toThrow(/32 bytes/);
  });
});

describe('estado en archivos (rama estado)', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const state: RunState = {
    public: { v: 1, lastProcessedDay: '2026-12-14', lastMonthlyCheck: '2026-12', verdicts: { KO: 'normal' }, failures: { count: 0, alerted: false } },
    private: { lastMessageDay: '2026-12-10', lastOtherMessageDay: '2026-12-10', buttonMessages: [{ messageId: 5, sentAt: 1 }] },
  };
  const fichas: Fichas = { v: 1, asOf: '2026-12-11', stocks: {} };

  it('sin archivos = sin estado; guardar y leer; la parte privada queda cifrada', async () => {
    dir = await mkdtemp(join(tmpdir(), 'estado-'));
    const store = new FileStateStore(dir, KEY);
    expect(await store.load()).toBeNull();
    expect(await store.loadFichas()).toBeNull();
    await store.save(state, fichas);
    expect(await store.load()).toEqual(state);
    expect(await store.loadFichas()).toEqual(fichas);
    const enc = await readFile(join(dir, 'private.enc'), 'utf8');
    expect(enc).not.toContain('2026-12-10');
    expect(await readFile(join(dir, 'public.json'), 'utf8')).not.toContain('lastMessageDay');
  });

  it('public.json inválido: error; sin private.enc: se olvidan las fechas de mensajes', async () => {
    dir = await mkdtemp(join(tmpdir(), 'estado-'));
    const store = new FileStateStore(dir, KEY);
    await store.save(state, fichas);
    await rm(join(dir, 'private.enc'));
    expect((await store.load())?.private).toEqual({});
    await writeFile(join(dir, 'public.json'), JSON.stringify({ v: 1, verdicts: { KO: 'regalada' }, failures: { count: 0, alerted: false } }));
    await expect(store.load()).rejects.toThrow(/public.json inválido: verdicts.KO/);
  });
});

// ── corrida diaria con dobles ──────────────────────────────────────────────────────────────────────────────────────

class MemoryStore implements StateStore {
  state: RunState | null = null;
  fichas: Fichas | null = null;
  saves = 0;
  async load() {
    return this.state ? structuredClone(this.state) : null;
  }
  async loadFichas() {
    return this.fichas ? structuredClone(this.fichas) : null;
  }
  async save(s: RunState, f: Fichas) {
    this.state = structuredClone(s);
    this.fichas = structuredClone(f);
    this.saves++;
  }
}

class FakeNotifier implements NotifierPort {
  sent: { text: string; opts?: SendOptions }[] = [];
  failAt = Number.POSITIVE_INFINITY;
  async send(text: string, opts?: SendOptions) {
    if (this.sent.length >= this.failAt) throw new Error('Telegram sendMessage falló: HTTP 500');
    this.sent.push({ text, ...(opts ? { opts } : {}) });
    return { messageId: 100 + this.sent.length };
  }
  async answerCallback() {}
  async clearButtons() {}
}

const AS_OF = '2026-12-11';
const facts = asFacts(makeFacts({ from: 2013, to: 2026, netIncome: () => 100 }));
const prices = { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, AS_OF, 150), splits: [] };
/** lunes 14/12/2026 08:17 de Argentina: se evalúa el viernes 11 */
const MON = Date.parse('2026-12-14T11:17:00Z');
const tickers = (n: number) => Array.from({ length: n }, (_, i) => `T${String(i + 1).padStart(2, '0')}`);

function deps(over: Partial<DailyDeps> & { store: StateStore; notifier: NotifierPort }, failing: string[] = []): DailyDeps {
  return {
    now: MON,
    mode: 'scheduled',
    list: tickers(3).map((t) => entry({ ticker: t, name: `Empresa ${t}` })),
    portfolio: [],
    sources: {
      fundamentals: [{ name: 'sec', companyFacts: async () => facts }],
      prices: [{ name: 'yahoo', history: async (t) => (failing.includes(t) ? Promise.reject(new ProviderError('yahoo', 'rate_limited', 'HTTP 429', 429)) : prices) }],
      rates: [{ name: 'treasury', tenYear: async () => ({ date: AS_OF, value: 0.045 }) }],
    },
    valuation: VALUATION_CONFIG,
    alerts: ALERTS_CONFIG,
    ...over,
  };
}

/** evalúa 16 acciones de verdad: con la máquina cargada pasa los 5 s que da vitest por defecto */
const SLOW_TEST_MS = 30_000;

describe('runDaily', () => {
  it('primera vez: resumen completo, estado y fichas guardados; el segundo disparo no hace nada', async () => {
    const store = new MemoryStore();
    const notifier = new FakeNotifier();
    const out = await runDaily(deps({ store, notifier }));
    expect(out).toEqual({ status: 'done', asOf: AS_OF, total: 3, evaluated: 3, messages: 1, configError: false, priceSources: { yahoo: 3 } });
    expect(notifier.sent[0]?.text).toContain('Resumen de valuación');
    expect(store.state?.public).toMatchObject({ lastProcessedDay: '2026-12-14', verdicts: { T01: 'normal', T02: 'normal', T03: 'normal' } });
    expect(store.state?.private.lastMessageDay).toBe('2026-12-14');
    expect(Object.keys(store.fichas?.stocks ?? {})).toEqual(['T01', 'T02', 'T03']);
    expect(store.fichas?.stocks.T01?.entry).toEqual({ ticker: 'T01', name: 'Empresa T01', primary: 'pe' });
    expect(store.fichas?.stocks.T01?.sources).toEqual({ facts: 'sec', prices: 'yahoo' });
    expect(store.fichas?.rate).toEqual({ source: 'treasury', date: AS_OF });

    const again = await runDaily(deps({ store, notifier, now: Date.parse('2026-12-14T11:47:00Z') }));
    expect(again).toEqual({ status: 'skipped' });
    expect(notifier.sent).toHaveLength(1);
    expect(store.saves).toBe(1);
  });

  it('anota los mensajes con botones y olvida los de más de 48 h', async () => {
    const store = new MemoryStore();
    store.state = {
      public: { v: 1, verdicts: {}, failures: { count: 0, alerted: false }, lastMonthlyCheck: '2026-12', lastProcessedDay: '2026-12-11' },
      private: { buttonMessages: [{ messageId: 1, sentAt: MON - 49 * 3_600_000 }, { messageId: 2, sentAt: MON - 47 * 3_600_000 }] },
    };
    const notifier = new FakeNotifier();
    // 16 acciones: la 16 es "solo categoría"; todas entran en barata (precio de hoy bajo) => mensaje con botón
    const cheap = { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, AS_OF, 101), splits: [] };
    const d = deps({ store, notifier, list: tickers(16).map((t) => entry({ ticker: t })) });
    await runDaily({ ...d, sources: { ...d.sources, prices: [{ name: 'yahoo', history: async () => cheap }] } });
    const last = notifier.sent[notifier.sent.length - 1];
    expect(last?.opts?.buttons?.flat().map((b) => b.data)).toEqual(['detalle:T16']);
    expect(store.state?.private.buttonMessages).toEqual([
      { messageId: 2, sentAt: MON - 47 * 3_600_000 },
      { messageId: 100 + notifier.sent.length, sentAt: MON },
    ]);
  }, SLOW_TEST_MS);

  it('aviso silencioso: se manda sin sonido y, sin botones, no queda anotado', async () => {
    const store = new MemoryStore();
    store.state = {
      public: { v: 1, verdicts: { T01: 'barata', T02: 'normal', T03: 'normal' }, failures: { count: 0, alerted: false }, lastMonthlyCheck: '2026-12', lastProcessedDay: '2026-12-11' },
      private: { lastOtherMessageDay: '2026-12-10' },
    };
    const notifier = new FakeNotifier();
    await runDaily(deps({ store, notifier }));
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.opts).toEqual({ silent: true });
    expect(store.state?.private.buttonMessages).toEqual([]);
  });

  it('si un envío falla, la corrida falla y NO guarda el estado (el segundo disparo reintenta)', async () => {
    const store = new MemoryStore();
    const notifier = new FakeNotifier();
    notifier.failAt = 0;
    await expect(runDaily(deps({ store, notifier }))).rejects.toThrow(/HTTP 500/);
    expect(store.saves).toBe(0);
  });

  it('una acción sin respuesta conserva su ficha anterior; el registro cuenta las fuentes de precios', async () => {
    const store = new MemoryStore();
    const notifier = new FakeNotifier();
    await runDaily(deps({ store, notifier }));
    const oldFicha = store.fichas?.stocks.T02;
    const out = await runDaily(deps({ store, notifier, now: Date.parse('2026-12-15T11:17:00Z') }, ['T02']));
    expect(out).toMatchObject({ evaluated: 2, priceSources: { yahoo: 2 } });
    expect(store.fichas?.stocks.T02).toEqual(oldFicha);
    expect(store.fichas?.stocks.T01?.evaluation.asOf).toBe('2026-12-14');
    expect(store.fichas?.asOf).toBe('2026-12-14');
  });

  it('configuración rota: avisa, no evalúa y guarda el día', async () => {
    const store = new MemoryStore();
    const notifier = new FakeNotifier();
    const out = await runDaily(deps({ store, notifier, portfolio: ['ZZZ'] }));
    expect(out).toMatchObject({ status: 'done', evaluated: 0, configError: true, messages: 1 });
    expect(notifier.sent[0]?.text).toContain('ZZZ está en tu cartera');
    expect(store.state?.public.lastProcessedDay).toBe('2026-12-14');
  });

  it('privacidad: lo que se publica (estado público y fichas) es igual con o sin cartera', async () => {
    const withP = new MemoryStore();
    const without = new MemoryStore();
    await runDaily(deps({ store: withP, notifier: new FakeNotifier(), portfolio: ['T02'] }));
    await runDaily(deps({ store: without, notifier: new FakeNotifier() }));
    expect(withP.state?.public).toEqual(without.state?.public);
    expect(withP.fichas).toEqual(without.fichas);
  });
});
