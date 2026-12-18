import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptJson, newStateKey } from '../src/adapters/state/crypto';
import { fichasSchema, type Fichas } from '../src/adapters/state/schemas';
import { handleUpdate, type ButtonDeps } from '../src/app/button';
import { expireButtons } from '../src/app/expire';
import { VALUATION_CONFIG } from '../src/core/config';
import { evaluate } from '../src/core/valuation/evaluate';
import worker, { type Env } from '../src/index';
import type { NotifierPort, SendOptions } from '../src/ports/notify';
import { asFacts, entry, makeCloses, makeFacts } from './valuation.fixtures';

const AS_OF = '2026-12-11';
const evaluation = evaluate(
  {
    entry: entry({ ticker: 'T16' }),
    facts: asFacts(makeFacts({ from: 2013, to: 2026, netIncome: () => 100 })),
    prices: { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, AS_OF, 110), splits: [] },
    riskFree: 0.045,
    asOf: AS_OF,
  },
  VALUATION_CONFIG,
);
const FICHAS: Fichas = { v: 1, asOf: AS_OF, stocks: { T16: { entry: { ticker: 'T16', name: 'Empresa 16', primary: 'pe' }, evaluation } } };
const NOW = Date.parse('2026-12-14T14:00:00Z');
const SENT = Math.floor(Date.parse('2026-12-14T11:17:00Z') / 1000);
const HOUR = 3_600_000;

class Recorder implements NotifierPort {
  calls: string[] = [];
  sent: string[] = [];
  async send(text: string, _opts?: SendOptions) {
    this.sent.push(text);
    this.calls.push('send');
    return { messageId: 1 };
  }
  async answerCallback(_id: string, text?: string) {
    this.calls.push(`answer${text ? `:${text}` : ''}`);
  }
  async clearButtons(chat: number, msg: number) {
    this.calls.push(`clear:${chat}:${msg}`);
  }
}

const update = (over: { chat?: number; from?: number; data?: string; date?: number } = {}) => ({
  update_id: 1,
  callback_query: {
    id: 'cb1',
    from: { id: over.from ?? 7 },
    data: over.data ?? 'detalle:T16',
    message: { message_id: 55, date: over.date ?? SENT, chat: { id: over.chat ?? 42 } },
  },
});

function deps(n: Recorder, over: Partial<ButtonDeps> = {}): ButtonDeps {
  return { now: NOW, chatId: '42', ttlHours: 5, notifier: n, loadFichas: async () => FICHAS, ...over };
}

describe('botón "Ver detalle"', () => {
  it('las fichas que escribe el workflow pasan la validación del Worker (con y sin fuentes)', () => {
    expect(fichasSchema.parse(JSON.parse(JSON.stringify(FICHAS)))).toEqual(FICHAS);
    const withSources: Fichas = { ...FICHAS, rate: { source: 'treasury', date: AS_OF }, stocks: { T16: { ...FICHAS.stocks.T16!, sources: { facts: 'sec', prices: 'tiingo' } } } };
    expect(fichasSchema.parse(JSON.parse(JSON.stringify(withSources)))).toEqual(withSources);
    expect(() => fichasSchema.parse({ ...withSources, rate: { source: '', date: AS_OF } })).toThrow();
  });

  it('muestra el detalle con la fecha de los números', async () => {
    const n = new Recorder();
    expect(await handleUpdate(update(), deps(n))).toBe('detail');
    expect(n.calls).toEqual(['answer', 'send']);
    expect(n.sent[0]).toContain('<b>T16</b> · Empresa 16');
    expect(n.sent[0]).toContain('Números del cierre del 11/12/2026');
  });

  it('otro chat u otro usuario (si está configurado): ni siquiera contesta', async () => {
    const n = new Recorder();
    expect(await handleUpdate(update({ chat: 99 }), deps(n))).toBe('ignored');
    expect(await handleUpdate(update({ from: 8 }), deps(n, { allowedUserId: '7' }))).toBe('ignored');
    expect(await handleUpdate(update({ from: 7 }), deps(n, { allowedUserId: '7' }))).toBe('detail');
    expect(n.calls).toEqual(['answer', 'send']);
  });

  it('vencimiento a las 5 h del envío: justo antes muestra, justo después no y quita los botones', async () => {
    const n = new Recorder();
    const at = (ms: number) => deps(n, { now: SENT * 1000 + ms });
    expect(await handleUpdate(update(), at(5 * HOUR - 1))).toBe('detail');
    n.calls = [];
    expect(await handleUpdate(update(), at(5 * HOUR))).toBe('expired');
    expect(n.calls).toEqual(['answer:Venció (pasaron más de 5 h)', 'clear:42:55']);
  });

  it('mensaje inaccesible (date = 0): vencido', async () => {
    const n = new Recorder();
    expect(await handleUpdate(update({ date: 0 }), deps(n))).toBe('expired');
  });

  it('datos raros, ticker que ya no está o fichas ilegibles', async () => {
    const n = new Recorder();
    expect(await handleUpdate({ hola: 1 }, deps(n))).toBe('ignored');
    expect(await handleUpdate(update({ data: 'otra-cosa' }), deps(n))).toBe('ignored');
    expect(await handleUpdate(update({ data: 'detalle:ZZZ' }), deps(n))).toBe('unknown_ticker');
    expect(await handleUpdate(update(), deps(n, { loadFichas: async () => Promise.reject(new Error('x')) }))).toBe('unavailable');
    expect(n.calls).toEqual(['answer', 'answer:ZZZ ya no está en la lista.', 'answer:No pude leer los números de la última corrida. Probá en un rato.']);
    expect(n.sent).toEqual([]);
  });
});

describe('cron de vencimiento', () => {
  const msgs = [
    { messageId: 1, sentAt: NOW - 4 * HOUR },
    { messageId: 2, sentAt: NOW - 5 * HOUR },
    { messageId: 3, sentAt: NOW - 30 * HOUR },
    { messageId: 4, sentAt: NOW - 48 * HOUR },
  ];
  it('quita los de 5 h o más (y menos de 48 h); un rechazo no corta el resto', async () => {
    const n = new Recorder();
    n.clearButtons = async (chat, msg) => {
      if (msg === 2) throw new Error('Telegram editMessageReplyMarkup falló: HTTP 400');
      n.calls.push(`clear:${chat}:${msg}`);
    };
    const r = await expireButtons({ now: NOW, chatId: '42', ttlHours: 5, keepHours: 48, notifier: n, loadPrivate: async () => ({ buttonMessages: msgs }) });
    expect(r).toEqual({ due: 2, cleared: 1, failed: 1 });
    expect(n.calls).toEqual(['clear:42:3']);
  });
  it('sin botones anotados no hace nada; chat inválido es error', async () => {
    const n = new Recorder();
    expect(await expireButtons({ now: NOW, chatId: '42', ttlHours: 5, keepHours: 48, notifier: n, loadPrivate: async () => ({}) })).toEqual({ due: 0, cleared: 0, failed: 0 });
    await expect(expireButtons({ now: NOW, chatId: 'abc', ttlHours: 5, keepHours: 48, notifier: n, loadPrivate: async () => ({}) })).rejects.toThrow(/no es un número/);
  });
});

describe('Worker de punta a punta (fetch simulado)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const KEY = newStateKey();
  const env = {
    TELEGRAM_TOKEN: 'TOK',
    TELEGRAM_CHAT_ID: '42',
    TELEGRAM_WEBHOOK_SECRET: 'sec_reto-1',
    STATE_KEY: KEY,
    STATE_BASE_URL: 'https://raw.example/estado',
    PROBE_TOKEN: 'p',
  } as unknown as Env;

  function stubFetch(privateBlob?: string) {
    const telegram: { method: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === 'https://raw.example/estado/fichas.json') return new Response(JSON.stringify(FICHAS));
      if (url === 'https://raw.example/estado/private.enc') return privateBlob ? new Response(privateBlob) : new Response('404', { status: 404 });
      const m = /^https:\/\/api\.telegram\.org\/botTOK\/(\w+)$/.exec(url);
      if (m) {
        telegram.push({ method: m[1] as string, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }));
      }
      return new Response('no', { status: 500 });
    });
    return telegram;
  }
  const post = (body: unknown, secret?: string) =>
    new Request('https://w/telegram', { method: 'POST', body: JSON.stringify(body), headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {} }) as unknown as Parameters<
      typeof worker.fetch
    >[0];
  const ctx = () => {
    const ps: Promise<unknown>[] = [];
    return { ps, c: { waitUntil: (p: Promise<unknown>) => ps.push(p), passThroughOnException() {} } as unknown as ExecutionContext };
  };

  it('webhook: sin el secret_token correcto, 401 y nada más', async () => {
    const telegram = stubFetch();
    expect((await worker.fetch(post(update()), env)).status).toBe(401);
    expect((await worker.fetch(post(update(), 'otro'), env)).status).toBe(401);
    expect(telegram).toEqual([]);
  });

  it('webhook: con el secret_token, contesta y manda el detalle leído de la rama estado', async () => {
    const telegram = stubFetch();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const res = await worker.fetch(post(update(), 'sec_reto-1'), env);
      expect(res.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(telegram.map((t) => t.method)).toEqual(['answerCallbackQuery', 'sendMessage']);
    expect(telegram[1]?.body).toMatchObject({ chat_id: '42', parse_mode: 'HTML' });
    expect(String(telegram[1]?.body.text)).toContain('Números del cierre del 11/12/2026');
  });

  it('cron: descifra private.enc y quita los botones vencidos; sin estado todavía, no hace nada', async () => {
    const blob = await encryptJson({ buttonMessages: [{ messageId: 77, sentAt: NOW - 6 * HOUR }, { messageId: 78, sentAt: NOW - HOUR }] }, KEY);
    const telegram = stubFetch(blob);
    const { ps, c } = ctx();
    await worker.scheduled({ scheduledTime: NOW, cron: '0 16-18 * * *', noRetry() {} } as ScheduledController, env, c);
    await Promise.all(ps);
    expect(telegram).toEqual([{ method: 'editMessageReplyMarkup', body: { chat_id: 42, message_id: 77, reply_markup: { inline_keyboard: [] } } }]);

    const none = stubFetch();
    const k = ctx();
    await worker.scheduled({ scheduledTime: NOW, cron: '0 16-18 * * *', noRetry() {} } as ScheduledController, env, k.c);
    await Promise.all(k.ps);
    expect(none).toEqual([]);
  });
});
