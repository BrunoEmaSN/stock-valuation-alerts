import { describe, expect, it, vi } from 'vitest';
import { MemoryState } from '../src/adapters/state/memory';
import { TelegramNotifier, escapeHtml } from '../src/adapters/notify/telegram';
import { callbackData, formatEntryAlert, formatExitAlert, parseCallbackData, signalId } from '../src/app/alerts';
import { handleUpdate, isAllowedUpdate, parseUpdate, processWebhook, type HandlerDeps } from '../src/app/telegram';
import { DEFAULT_CONFIG } from '../src/core/config';
import type { Candle } from '../src/core/types';
import { evaluateTrendEntry, planTrend } from '../src/core/trend/trend';
import type { NotifierPort } from '../src/ports/notify';
import { DAY } from './series';

const ME = '4242';

function fakeNotifier() {
  const sent: { text: string; buttons?: unknown }[] = [];
  const answers: { id: string; text?: string }[] = [];
  const cleared: [number, number][] = [];
  const n: NotifierPort = {
    send: async (text, opts) => void sent.push({ text, buttons: opts?.buttons }),
    answerCallback: async (id, text) => void answers.push({ id, text }),
    clearButtons: async (c, m) => void cleared.push([c, m]),
  };
  return { n, sent, answers, cleared };
}

/** Siembra una señal para que los botones tengan a qué referirse (si no existe, el estado responde `unknown`). */
async function seed(st: MemoryState, id: string): Promise<void> {
  const [symbol, t] = id.split(':') as [string, string];
  await st.insertSignal({ id, symbol, side: 'long', candleT: Number(t) || 1, entry: 100, stop: 90, r: 10, rulesVersion: 'r1-test', createdAt: 0 });
}

const msg = (text: string, from = Number(ME), type = 'private') => ({ update_id: 1, message: { message_id: 10, from: { id: from }, chat: { id: from, type }, text } });
const press = (data: string, from = Number(ME), type = 'private') => ({ update_id: 2, callback_query: { id: 'cb1', from: { id: from }, data, message: { message_id: 77, chat: { id: from, type } } } });

function deps(): HandlerDeps & { f: ReturnType<typeof fakeNotifier>; st: MemoryState } {
  const f = fakeNotifier();
  const st = new MemoryState();
  return { notifier: f.n, state: st, allowedUserId: ME, now: 1, f, st };
}
const run = (u: unknown, d: HandlerDeps) => {
  const p = parseUpdate(u);
  if (!p) throw new Error('update inválido');
  return handleUpdate(p, d);
};

describe('autorización', () => {
  it('solo el usuario permitido, en chat privado', () => {
    expect(isAllowedUpdate(parseUpdate(msg('/estado'))!, ME)).toBe(true);
    expect(isAllowedUpdate(parseUpdate(msg('/estado', 999))!, ME)).toBe(false);
    expect(isAllowedUpdate(parseUpdate(msg('/estado', Number(ME), 'group'))!, ME)).toBe(false);
    expect(isAllowedUpdate(parseUpdate(press('a:L:x', 999))!, ME)).toBe(false);
  });
  it('sin usuario configurado, nadie pasa', () => {
    expect(isAllowedUpdate(parseUpdate(msg('/estado'))!, undefined)).toBe(false);
    expect(isAllowedUpdate(parseUpdate(msg('/estado'))!, '')).toBe(false);
  });
  it('un usuario no permitido no recibe respuesta ni cambia el estado', async () => {
    const d = deps();
    await run(msg('/pausa', 999), d);
    await run(press('a:L:BTC-USDT-PERP:1', 999), d);
    expect(d.f.sent).toEqual([]);
    expect(d.f.answers).toEqual([]);
    expect(await d.st.isPaused()).toBe(false);
    expect((await d.st.status()).decisions).toBe(0);
  });
  it('parseUpdate descarta basura sin lanzar', () => {
    expect(parseUpdate(null)).toBeUndefined();
    expect(parseUpdate({ foo: 1 })).toBeUndefined();
    expect(parseUpdate({ update_id: 'x' })).toBeUndefined();
  });
});

describe('comandos', () => {
  it('/pausa y /reanudar cambian el estado y confirman', async () => {
    const d = deps();
    await run(msg('/pausa'), d);
    expect(await d.st.isPaused()).toBe(true);
    await run(msg('/reanudar'), d);
    expect(await d.st.isPaused()).toBe(false);
    expect(d.f.sent).toHaveLength(2);
  });
  it('/estado refleja pausa y última decisión; acepta /estado@NombreBot y mayúsculas', async () => {
    const d = deps();
    await run(msg('/pausa'), d);
    await seed(d.st, 'BTC-USDT-PERP:5');
    await run(press(callbackData('long', 'BTC-USDT-PERP:5')), d);
    await run(msg('/ESTADO@mi_bot'), d);
    const t = d.f.sent[d.f.sent.length - 1]!.text;
    expect(t).toContain('en pausa');
    expect(t).toContain('decisiones registradas: 1');
    expect(t).toContain('Entrada long');
    expect(t).toContain('BTC-USDT-PERP:5');
  });
  it('comando desconocido responde con la ayuda; texto sin / se ignora', async () => {
    const d = deps();
    await run(msg('/hola'), d);
    expect(d.f.sent[0]!.text).toContain('Comando no reconocido');
    await run(msg('hola'), d);
    expect(d.f.sent).toHaveLength(1);
  });
});

describe('botones', () => {
  it('registra la decisión, responde y saca los botones del mensaje', async () => {
    const d = deps();
    await seed(d.st, 'ETH-USDT-PERP:9');
    await run(press(callbackData('short', 'ETH-USDT-PERP:9')), d);
    expect((await d.st.getSignal('ETH-USDT-PERP:9'))?.decision).toBe('short');
    expect(d.f.answers[0]).toEqual({ id: 'cb1', text: 'Entrada short' });
    expect(d.f.cleared).toEqual([[Number(ME), 77]]);
  });
  it('doble toque: idempotente y avisa; cambiar de decisión lo dice', async () => {
    const d = deps();
    await seed(d.st, 'X:1');
    await run(press(callbackData('long', 'X:1')), d);
    await run(press(callbackData('long', 'X:1')), d);
    expect(d.f.answers[1]!.text).toBe('Ya estaba registrado');
    await run(press(callbackData('none', 'X:1')), d);
    expect(d.f.answers[2]!.text).toContain('antes: Entrada long');
    expect((await d.st.status()).decisions).toBe(1);
  });
  it('señal inexistente: lo dice y no inventa un registro', async () => {
    const d = deps();
    await run(press(callbackData('long', 'FANTASMA:9')), d);
    expect(d.f.answers[0]!.text).toBe('Esa señal ya no existe');
    expect((await d.st.status()).decisions).toBe(0);
  });
  it('botón desconocido: lo dice y no registra nada', async () => {
    const d = deps();
    await run(press('zzz'), d);
    expect(d.f.answers[0]!.text).toBe('Botón no reconocido');
    expect((await d.st.status()).decisions).toBe(0);
  });
  it('si no se pueden sacar los botones, la decisión igual queda registrada', async () => {
    const d = deps();
    d.notifier.clearButtons = async () => { throw new Error('mensaje viejo'); };
    await seed(d.st, 'X:2');
    await run(press(callbackData('closed', 'X:2')), d);
    expect((await d.st.getSignal('X:2'))?.closedAt).toBe(1);
  });
  it('callbackData <-> parseCallbackData ida y vuelta, y rechaza formatos ajenos', () => {
    for (const dc of ['long', 'short', 'none', 'closed'] as const) expect(parseCallbackData(callbackData(dc, 'BTC-USDT-PERP:123'))).toEqual({ decision: dc, signalId: 'BTC-USDT-PERP:123' });
    expect(parseCallbackData('a:X:foo')).toBeUndefined();
    expect(parseCallbackData('b:L:foo')).toBeUndefined();
    expect(parseCallbackData('a:L:')).toBeUndefined();
  });
});

describe('webhook', () => {
  const SECRET = 'secret-de-prueba-0123456789';
  const req = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    new Request('https://w.example/telegram', { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined });
  const wd = () => ({ ...deps(), secret: SECRET });

  it('sin o con secreto equivocado: 401 y no procesa nada', async () => {
    const d = wd();
    for (const h of [{} as Record<string, string>, { 'x-telegram-bot-api-secret-token': 'otro' }, { 'x-telegram-bot-api-secret-token': '' }]) {
      expect((await processWebhook(req(msg('/pausa'), h), d)).status).toBe(401);
    }
    expect(await d.st.isPaused()).toBe(false);
  });
  it('sin secreto configurado: nadie pasa, ni con header vacío', async () => {
    const d = { ...wd(), secret: undefined };
    expect((await processWebhook(req(msg('/pausa'), { 'x-telegram-bot-api-secret-token': '' }), d)).status).toBe(401);
  });
  it('con secreto correcto procesa y responde 200', async () => {
    const d = wd();
    expect((await processWebhook(req(msg('/pausa'), { 'x-telegram-bot-api-secret-token': SECRET }), d)).status).toBe(200);
    expect(await d.st.isPaused()).toBe(true);
  });
  it('método distinto de POST: 405', async () => {
    expect((await processWebhook(req(null, {}, 'GET'), wd())).status).toBe(405);
  });
  it('cuerpo inválido o JSON roto: 200 (evita reintentos) sin procesar', async () => {
    const d = wd();
    const h = { 'x-telegram-bot-api-secret-token': SECRET };
    expect((await processWebhook(req({ basura: true }, h), d)).status).toBe(200);
    const broken = new Request('https://w.example/telegram', { method: 'POST', headers: h, body: '{no json' });
    expect((await processWebhook(broken, d)).status).toBe(200);
  });
  it('si el estado falla: 200, no se cae, y avisa al usuario autorizado sin detalles internos', async () => {
    const d = wd();
    d.state = Object.assign(Object.create(d.st) as MemoryState, { setPaused: async () => { throw new Error('boom secreto-interno'); } });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await processWebhook(req(msg('/pausa'), { 'x-telegram-bot-api-secret-token': SECRET }), d);
    spy.mockRestore();
    expect(r.status).toBe(200);
    expect(d.f.sent[0]!.text).toContain('No pude procesar');
    expect(d.f.sent[0]!.text).not.toContain('secreto-interno');
  });
});

describe('mensajes de aviso', () => {
  const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: 1_700_000_000_000 + i * DAY, o, h, l, c, v: 1 });
  const candles = [...Array.from({ length: 90 }, (_, i) => k(i, 200, 201, 199, 200)), k(90, 201, 206, 201, 205)];
  const e = (() => {
    const r = evaluateTrendEntry(candles, DEFAULT_CONFIG);
    if (!r.pass) throw new Error(r.reason);
    return r.entry;
  })();
  const plan = (() => {
    const p = planTrend(e, 100, DEFAULT_CONFIG);
    if (!p.pass) throw new Error(p.reason);
    return p.plan;
  })();

  it('entrada: lado, entrada, stop, 1R, tamaño, recordatorio del stop y versión de reglas', () => {
    const a = formatEntryAlert('BTC-USDT-PERP', e.candleT, plan, e.brokenLevel, DEFAULT_CONFIG);
    expect(a.text).toContain('LONG BTC');
    expect(a.text).toContain('máximo de 55 días');
    expect(a.text).toContain('Poné el stop en el exchange');
    expect(a.text).toContain(plan.rulesVersion);
    expect(a.text).toContain('Tamaño para arriesgar 100 USDT');
  });
  it('los botones llevan el id de la señal y caben en 64 bytes con los símbolos reales', () => {
    for (const sym of ['BTC-USDT-PERP', 'DOGE-USDT-PERP', 'BNB-USDT-PERP']) {
      const a = formatEntryAlert(sym, e.candleT, plan, e.brokenLevel, DEFAULT_CONFIG);
      const flat = a.buttons.flat();
      expect(flat.map((b) => parseCallbackData(b.data)?.decision)).toEqual(['long', 'none']);
      for (const b of flat) expect(new TextEncoder().encode(b.data).length).toBeLessThanOrEqual(64);
      expect(parseCallbackData(flat[0]!.data)?.signalId).toBe(signalId(sym, e.candleT));
    }
  });
  it('short: el botón registra short', () => {
    const a = formatEntryAlert('ETH-USDT-PERP', 1, { ...plan, side: 'short' }, 1, DEFAULT_CONFIG);
    expect(a.text).toContain('SHORT ETH');
    expect(a.text).toContain('mínimo de 55 días');
    expect(parseCallbackData(a.buttons[0]![0]!.data)?.decision).toBe('short');
  });
  it('salida: motivo escapado y botón "Cerré"', () => {
    const a = formatExitAlert('SOL-USDT-PERP', 'SOL-USDT-PERP:5', 'long', { exit: true, level: 1, reason: 'cierre <1 & más' });
    expect(a.text).toContain('SALIDA LONG SOL');
    expect(a.text).toContain('cierre &lt;1 &amp; más');
    expect(parseCallbackData(a.buttons[0]![0]!.data)).toEqual({ decision: 'closed', signalId: 'SOL-USDT-PERP:5' }); // cierra la señal de ENTRADA
  });
});

describe('TelegramNotifier', () => {
  const mk = (ok = true, status = 200) => {
    const calls: { url: string; body: any }[] = [];
    const f = (async (u: string, i: RequestInit) => {
      calls.push({ url: String(u), body: JSON.parse(String(i.body)) });
      return new Response('{}', { status: ok ? 200 : status });
    }) as unknown as typeof fetch;
    return { calls, n: new TelegramNotifier('TOKEN123', '555', f) };
  };
  it('send arma el teclado en línea con callback_data', async () => {
    const { calls, n } = mk();
    await n.send('hola', { buttons: [[{ text: 'A', data: 'a:L:x' }]] });
    expect(calls[0]!.url).toContain('/sendMessage');
    expect(calls[0]!.body.reply_markup).toEqual({ inline_keyboard: [[{ text: 'A', callback_data: 'a:L:x' }]] });
    expect(calls[0]!.body.chat_id).toBe('555');
  });
  it('sin botones no manda reply_markup', async () => {
    const { calls, n } = mk();
    await n.send('hola');
    expect(calls[0]!.body.reply_markup).toBeUndefined();
  });
  it('callback_data de más de 64 bytes se rechaza (Telegram lo rechazaría)', async () => {
    const { n } = mk();
    await expect(n.send('x', { buttons: [[{ text: 'A', data: 'x'.repeat(65) }]] })).rejects.toThrow('64 bytes');
  });
  it('answerCallback y clearButtons llaman al método correcto', async () => {
    const { calls, n } = mk();
    await n.answerCallback('id1', 'ok');
    await n.clearButtons(555, 9);
    expect(calls[0]!.url).toContain('/answerCallbackQuery');
    expect(calls[0]!.body).toEqual({ callback_query_id: 'id1', text: 'ok' });
    expect(calls[1]!.url).toContain('/editMessageReplyMarkup');
    expect(calls[1]!.body.reply_markup).toEqual({ inline_keyboard: [] });
  });
  it('el error NO incluye la URL ni el token', async () => {
    const { n } = mk(false, 500);
    const err = await n.send('x').catch((e: Error) => e);
    expect((err as Error).message).toBe('Telegram sendMessage falló: HTTP 500');
    expect((err as Error).message).not.toContain('TOKEN123');
  });
  it('escapeHtml', () => expect(escapeHtml('<a & b>')).toBe('&lt;a &amp; b&gt;'));
});
