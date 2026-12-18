import { describe, expect, it } from 'vitest';
import { getJson } from '../src/adapters/http';
import { TelegramNotifier, escapeHtml } from '../src/adapters/notify/telegram';
import { isAuthorized, safeEqual } from '../src/app/auth';
import { configVersion } from '../src/core/config';
import worker, { type Env } from '../src/index';
import { ProviderError } from '../src/ports/errors';
import { newD1 } from './d1shim';

const respond = (status: number, body: unknown = {}) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('auth', () => {
  it('safeEqual', async () => {
    expect(await safeEqual('abc', 'abc')).toBe(true);
    expect(await safeEqual('abc', 'abd')).toBe(false);
    expect(await safeEqual('abc', 'abcd')).toBe(false);
  });
  it('isAuthorized exige Bearer correcto y secreto configurado', async () => {
    const req = (h?: string) => new Request('https://w/x', h ? { headers: { authorization: h } } : {});
    expect(await isAuthorized(req('Bearer s3'), 's3')).toBe(true);
    expect(await isAuthorized(req('Bearer otro'), 's3')).toBe(false);
    expect(await isAuthorized(req('s3'), 's3')).toBe(false);
    expect(await isAuthorized(req(), 's3')).toBe(false);
    expect(await isAuthorized(req('Bearer '), '')).toBe(false);
    expect(await isAuthorized(req('Bearer x'), undefined)).toBe(false);
  });
});

describe('getJson: errores clasificados', () => {
  it('devuelve el JSON y manda los encabezados extra', async () => {
    let ua: string | null = null;
    const fetchFn = async (_u: string, init?: RequestInit) => {
      ua = new Headers(init?.headers).get('user-agent');
      return new Response('{"a":1}', { status: 200 });
    };
    expect(await getJson('p', 'https://x', { fetchFn, headers: { 'user-agent': 'bot' } })).toEqual({ a: 1 });
    expect(ua).toBe('bot');
  });
  it.each([
    [403, 'geo_blocked'],
    [451, 'geo_blocked'],
    [429, 'rate_limited'],
    [404, 'http'],
  ])('HTTP %i -> %s', async (status, kind) => {
    await expect(getJson('p', 'https://x', { fetchFn: respond(status) })).rejects.toMatchObject({ kind });
  });
  it('JSON roto -> parse; 5xx y red se reintentan una vez', async () => {
    await expect(getJson('p', 'https://x', { fetchFn: respond(200, '{no') })).rejects.toMatchObject({ kind: 'parse' });
    let n = 0;
    const flaky = async () => (++n === 1 ? new Response('', { status: 503 }) : new Response('{"ok":true}', { status: 200 }));
    expect(await getJson('p', 'https://x', { fetchFn: flaky })).toEqual({ ok: true });
    const down = async (): Promise<Response> => Promise.reject(new TypeError('fetch failed'));
    await expect(getJson('p', 'https://x', { fetchFn: down })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('Telegram', () => {
  it('escapa HTML', () => {
    expect(escapeHtml('<b>&"')).toBe('&lt;b&gt;&amp;"');
  });
  it('manda HTML al chat configurado; rechaza textos largos en vez de recortarlos', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200 });
    }) as typeof fetch;
    const n = new TelegramNotifier('TOKEN123', '42', fetchFn);
    expect(await n.send('x'.repeat(4096))).toEqual({ messageId: 77 });
    expect(calls[0]?.url).toBe('https://api.telegram.org/botTOKEN123/sendMessage');
    expect(calls[0]?.body).toMatchObject({ chat_id: '42', parse_mode: 'HTML' });
    expect(calls[0]?.body).not.toHaveProperty('disable_notification');
    expect(String(calls[0]?.body.text)).toHaveLength(4096);
    await expect(n.send('x'.repeat(4097))).rejects.toThrow(/excede 4096/);
    expect(calls).toHaveLength(1);
    await n.send('shh', { silent: true });
    expect(calls[1]?.body).toMatchObject({ disable_notification: true });
    const weird = new TelegramNotifier('T', '1', (async () => new Response('{}')) as typeof fetch);
    await expect(weird.send('x')).rejects.toThrow(/sin message_id/);
  });
  it('token y chat mal pegados (espacios, salto de línea) se limpian', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    }) as typeof fetch;
    await new TelegramNotifier(' TOKEN123\n', '42\r\n', fetchFn).send('x');
    expect(calls[0]?.url).toBe('https://api.telegram.org/botTOKEN123/sendMessage');
    expect(calls[0]?.body.chat_id).toBe('42');
  });
  it('el error NUNCA incluye la URL (contiene el token)', async () => {
    const n = new TelegramNotifier('TOKEN123', '42', (async () => new Response('', { status: 401 })) as typeof fetch);
    const err = (await n.send('hola').then(() => undefined, (e: unknown) => e)) as Error;
    expect(err.message).toMatch(/HTTP 401/);
    expect(err.message).not.toContain('TOKEN123');
  });
  it('callback_data de más de 64 bytes se rechaza', async () => {
    const n = new TelegramNotifier('T', '1', (async () => new Response('{}')) as typeof fetch);
    await expect(n.send('x', { buttons: [[{ text: 'b', data: 'x'.repeat(65) }]] })).rejects.toThrow(/64 bytes/);
  });
});

describe('configVersion', () => {
  it('determinística y sensible a cualquier cambio', () => {
    expect(configVersion('v1', { a: 1 })).toMatch(/^v1-[0-9a-f]{8}$/);
    expect(configVersion('v1', { a: 1 })).toBe(configVersion('v1', { a: 1 }));
    expect(configVersion('v1', { a: 2 })).not.toBe(configVersion('v1', { a: 1 }));
  });
});

describe('Worker mínimo', () => {
  const env = { PROBE_TOKEN: 'p', TELEGRAM_TOKEN: 't', TELEGRAM_CHAT_ID: 'c' } as unknown as Env;
  const call = (path: string, auth?: string) =>
    worker.fetch(new Request(`https://w${path}`, auth ? { headers: { authorization: auth } } : {}) as never, env);
  it('/health exige Bearer; lo demás es 404', async () => {
    expect((await call('/health')).status).toBe(401);
    expect(await (await call('/health', 'Bearer p')).json()).toEqual({ ok: true });
    expect((await call('/otra')).status).toBe(404);
  });
});

describe('d1shim (SQLite real)', () => {
  it('ejecuta SQL parametrizado', async () => {
    const db = newD1();
    await db.prepare('CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)').run();
    expect((await db.prepare('INSERT INTO t VALUES (?, ?)').bind('a', 1).run()).meta.changes).toBe(1);
    expect(await db.prepare('SELECT v FROM t WHERE k = ?').bind('a').first()).toEqual({ v: 1 });
    expect((await db.prepare('SELECT * FROM t').all()).results).toHaveLength(1);
  });
});
