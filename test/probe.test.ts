import { describe, expect, it } from 'vitest';
import { formatProbe, probeProviders } from '../src/app/probe';
import { isAuthorized, safeEqual } from '../src/app/auth';
import { ProviderError, type MarketDataPort } from '../src/ports/market';
import { NOW, closedCanonical } from './helpers';

const ok: MarketDataPort = { name: 'okx', getCandles: async () => closedCanonical };
const blocked: MarketDataPort = {
  name: 'bybit',
  getCandles: async () => {
    throw new ProviderError('bybit', 'geo_blocked', 'HTTP 403', 403);
  },
};

describe('probe', () => {
  it('resume ok y errores por proveedor y temporalidad', async () => {
    const r = await probeProviders([ok, blocked], 'BTC-USDT-PERP', NOW);
    expect(r).toHaveLength(4);
    expect(r.filter((x) => x.ok).map((x) => x.provider)).toEqual(['okx', 'okx']);
    expect(r.find((x) => x.provider === 'bybit')).toMatchObject({ ok: false, errorKind: 'geo_blocked', status: 403 });
  });

  it('formatea un mensaje con ✅/❌ y lista los operativos', async () => {
    const r = await probeProviders([ok, blocked], 'BTC-USDT-PERP', NOW);
    const txt = formatProbe(r, { trigger: 'http', now: NOW, colo: 'EZE', loc: 'AR' });
    expect(txt).toContain('✅ <b>okx</b> 15m');
    expect(txt).toContain('❌ <b>bybit</b> 15m: geo_blocked (HTTP 403)');
    expect(txt).toContain('Operativos: okx');
    expect(txt).toContain('colo EZE');
  });

  it('avisa si ninguno responde', async () => {
    const r = await probeProviders([blocked], 'BTC-USDT-PERP', NOW);
    expect(formatProbe(r, { trigger: 'cron', now: NOW })).toContain('Ningún proveedor responde');
  });
});

describe('auth', () => {
  it('safeEqual', async () => {
    expect(await safeEqual('abc', 'abc')).toBe(true);
    expect(await safeEqual('abc', 'abd')).toBe(false);
    expect(await safeEqual('abc', 'abcd')).toBe(false);
  });

  it('isAuthorized exige Bearer correcto y secreto configurado', async () => {
    const req = (h?: string) => new Request('https://x/probe', { headers: h ? { authorization: h } : {} });
    expect(await isAuthorized(req('Bearer s3cret'), 's3cret')).toBe(true);
    expect(await isAuthorized(req('Bearer otro'), 's3cret')).toBe(false);
    expect(await isAuthorized(req(), 's3cret')).toBe(false);
    expect(await isAuthorized(req('Bearer s3cret'), undefined)).toBe(false);
    expect(await isAuthorized(req('Bearer '), '')).toBe(false);
  });
});
