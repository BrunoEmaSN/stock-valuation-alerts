import { describe, expect, it } from 'vitest';
import { parseCompanyFacts, fetchCompanyFacts } from '../src/adapters/fundamentals/sec';
import { fetchTenYearYield, parseChart } from '../src/adapters/quotes/yahoo';
import { D1ValuationStore, MemoryValuationStore } from '../src/adapters/state/valuation';
import { handleSnapshotUpload, runValuation, type QuoteSource, type ValuationDeps } from '../src/app/valuation';
import { DEFAULT_VALUATION } from '../src/core/config';
import type { ValuationSnapshot } from '../src/core/valuation/snapshot';
import { ProviderError } from '../src/ports/market';
import type { NotifierPort } from '../src/ports/notify';
import type { ValuationStorePort } from '../src/ports/valuation';
import { newD1 } from './d1shim';

const T = (d: string) => Date.parse(`${d}T00:00:00Z`);
// 2026-12-15 es martes; 2026-12-21, lunes.
const TUE = T('2026-12-15') + 5 * 60_000;
const WED = T('2026-12-16') + 5 * 60_000;
const MON = T('2026-12-21') + 5 * 60_000;

const snap = (ticker: string, o: Partial<ValuationSnapshot> = {}): ValuationSnapshot => ({
  v: 1,
  ticker,
  name: `Empresa ${ticker}`,
  cik: '1',
  primary: 'pe',
  sharesPerUnit: 1,
  riskPremium: 0.03,
  periodEnd: '2026-09-30',
  basis: 'ttm',
  revenue: 1000,
  operatingIncome: 150,
  netIncome: 100,
  ebitda: 200,
  fcf: 50,
  debt: 300,
  cash: 100,
  equity: 500,
  shares: 100,
  // P/E histórico 10..24: precio 11 = barata, 17 = normal, 23 = cara
  history: [10, 12, 14, 16, 18, 20, 22, 24].map((pe, i) => ({ year: 2016 + i, pe, evEbitda: pe / 2 })),
  flags: [],
  builtAt: 0,
  ...o,
});

function harness(store: ValuationStorePort = new MemoryValuationStore()) {
  const sent: string[] = [];
  let failSend = false;
  const notifier: NotifierPort = {
    send: async (text) => {
      if (failSend) throw new Error('telegram caído');
      sent.push(text);
    },
    answerCallback: async () => undefined,
    clearButtons: async () => undefined,
  };
  const prices: Record<string, number | Error> = {};
  const quotes: QuoteSource = {
    price: async (t) => {
      const p = prices[t];
      if (p === undefined || p instanceof Error) throw p ?? new Error('sin precio');
      return p;
    },
    tenYear: async () => 0.05,
  };
  const deps = (now: number, o: Partial<ValuationDeps> = {}): ValuationDeps => ({ store, notifier, quotes, cfg: DEFAULT_VALUATION, now, lastAttempt: false, ...o });
  return { sent, prices, deps, store, setFailSend: (v: boolean) => void (failSend = v) };
}

describe('runValuation (cron diario)', () => {
  it('sin fichas no hace nada ni manda mensajes', async () => {
    const h = harness();
    expect(await runValuation(h.deps(TUE))).toMatchObject({ skipped: false, evaluated: 0, sent: 'none' });
    expect(h.sent).toEqual([]);
  });

  it('primera corrida: resumen completo; mismo día: no repite', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA'), snap('BBB')], 0);
    Object.assign(h.prices, { AAA: 11, BBB: 23 });
    expect(await runValuation(h.deps(TUE))).toMatchObject({ sent: 'summary', evaluated: 2, changes: 2 });
    expect(h.sent[0]).toMatch(/resumen/);
    expect(h.sent[0]).toMatch(/AAA.*BARATA/);
    expect(h.sent[0]).toMatch(/BBB.*CARA/);
    expect(h.sent[0]).toMatch(/Bono EE.UU. 10 años: 5.0 %/);
    expect(await runValuation(h.deps(TUE + 30 * 60_000))).toMatchObject({ skipped: true });
    expect(h.sent).toHaveLength(1);
  });

  it('otro día: avisa solo las que CAMBIAN de categoría', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA'), snap('BBB')], 0);
    Object.assign(h.prices, { AAA: 11, BBB: 23 });
    await runValuation(h.deps(TUE));
    Object.assign(h.prices, { AAA: 17, BBB: 23 });
    expect(await runValuation(h.deps(WED))).toMatchObject({ sent: 'changes', changes: 1 });
    expect(h.sent[1]).toMatch(/cambio de categoría/);
    expect(h.sent[1]).toMatch(/BARATA → .*AAA.*normal/);
    expect(h.sent[1]).not.toMatch(/BBB/);
    expect((await h.store.verdicts()).get('AAA')).toBe('normal');
  });

  it('sin cambios: no manda nada', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA')], 0);
    h.prices.AAA = 17;
    await runValuation(h.deps(TUE));
    expect(await runValuation(h.deps(WED))).toMatchObject({ sent: 'none', changes: 0 });
    expect(h.sent).toHaveLength(1);
  });

  it('lunes: resumen semanal una sola vez aunque haya reintentos', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA')], 0);
    h.prices.AAA = 17;
    await runValuation(h.deps(TUE));
    expect(await runValuation(h.deps(MON))).toMatchObject({ sent: 'summary' });
    expect(await runValuation(h.deps(MON + 30 * 60_000, { forceSummary: false }))).toMatchObject({ skipped: true });
    expect(h.sent).toHaveLength(2);
  });

  it('falla un precio: no da el día por hecho; el reintento la evalúa sin repetir avisos de las otras', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA'), snap('BBB')], 0);
    Object.assign(h.prices, { AAA: 17, BBB: 17 });
    await runValuation(h.deps(TUE));
    Object.assign(h.prices, { AAA: 11, BBB: new ProviderError('yahoo', 'network', 'caído') });
    expect(await runValuation(h.deps(WED))).toMatchObject({ failed: ['BBB'], changes: 1, sent: 'changes' });
    h.prices.BBB = 23;
    expect(await runValuation(h.deps(WED + 30 * 60_000))).toMatchObject({ failed: [], changes: 1, sent: 'changes' });
    expect(h.sent[2]).toMatch(/BBB/);
    expect(h.sent[2]).not.toMatch(/AAA/);
    expect(await runValuation(h.deps(WED + 60 * 60_000))).toMatchObject({ skipped: true });
  });

  it('último intento con precios fallando: igual cierra el día', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA')], 0);
    h.prices.AAA = new Error('x');
    await runValuation(h.deps(TUE, { lastAttempt: true }));
    expect(await runValuation(h.deps(TUE + 1))).toMatchObject({ skipped: true });
  });

  it('si Telegram falla, no guarda las categorías: el reintento vuelve a avisar', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA')], 0);
    h.prices.AAA = 11;
    h.setFailSend(true);
    await expect(runValuation(h.deps(TUE))).rejects.toThrow(/telegram/);
    expect((await h.store.verdicts()).size).toBe(0);
    h.setFailSend(false);
    expect(await runValuation(h.deps(TUE + 1))).toMatchObject({ sent: 'summary' });
  });

  it('sin tasa a 10 años igual evalúa (solo falta el crecimiento implícito)', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA')], 0);
    h.prices.AAA = 11;
    const d = h.deps(TUE);
    const r = await runValuation({ ...d, quotes: { ...d.quotes, tenYear: async () => Promise.reject(new Error('x')) } });
    expect(r.evaluations[0]).toMatchObject({ verdict: 'barata', impliedGrowth: null });
    expect(h.sent[0]).toMatch(/10 años: n\/d/);
  });

  it('escapa el HTML de los datos variables (nombre y alertas)', async () => {
    const h = harness();
    await h.store.replaceSnapshots([snap('AAA', { name: 'A<b>&C', flags: ['<script>'] })], 0);
    h.prices.AAA = 17;
    await runValuation(h.deps(TUE));
    expect(h.sent[0]).toContain('A&lt;b&gt;&amp;C');
    expect(h.sent[0]).toContain('&lt;script&gt;');
    expect(h.sent[0]).not.toContain('<script>');
  });
});

describe('POST /valuation/snapshots', () => {
  const req = (body: unknown, o: { token?: string; method?: string; raw?: string } = {}) =>
    new Request('https://w/valuation/snapshots', {
      method: o.method ?? 'POST',
      headers: { authorization: `Bearer ${o.token ?? 'secreto'}`, 'content-type': 'application/json' },
      ...((o.method ?? 'POST') === 'POST' ? { body: o.raw ?? JSON.stringify(body) } : {}),
    });
  const call = (r: Request, store: ValuationStorePort = new MemoryValuationStore(), o: { token: string | undefined } = { token: 'secreto' }) =>
    handleSnapshotUpload(r, { token: o.token, store, now: 1 });

  it('método y autenticación', async () => {
    expect((await call(req(null, { method: 'GET' }))).status).toBe(405);
    expect((await call(req([snap('AAA')], { token: 'otro' }))).status).toBe(401);
    expect((await call(req([snap('AAA')]), new MemoryValuationStore(), { token: undefined })).status).toBe(401);
  });

  it('valida: JSON roto, ficha inválida, vacío, repetidos, demasiado grande', async () => {
    expect((await call(req(null, { raw: '{no' }))).status).toBe(400);
    expect((await call(req([{ ...snap('AAA'), shares: -1 }]))).status).toBe(400);
    expect((await call(req([]))).status).toBe(400);
    expect((await call(req([snap('AAA'), snap('AAA')]))).status).toBe(400);
    expect((await call(req(null, { raw: 'x'.repeat(300 * 1024) }))).status).toBe(413);
    expect((await call(req(Array.from({ length: 26 }, (_, i) => snap(`T${i}`))))).status).toBe(400);
  });

  it('reemplaza la lista: las acciones que no vienen se borran (y su categoría)', async () => {
    const store = new MemoryValuationStore();
    await store.replaceSnapshots([snap('AAA'), snap('BBB')], 0);
    await store.setVerdict('BBB', 'cara', 0);
    const r = await call(req([snap('AAA'), snap('CCC')]), store);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, count: 2, tickers: ['AAA', 'CCC'] });
    expect((await store.listSnapshots()).map((s) => s.ticker)).toEqual(['AAA', 'CCC']);
    expect((await store.verdicts()).has('BBB')).toBe(false);
  });
});

describe.each([
  ['memoria', (): ValuationStorePort => new MemoryValuationStore()],
  ['D1 (SQLite real)', (): ValuationStorePort => new D1ValuationStore(newD1())],
])('contrato de ValuationStorePort · %s', (_n, make) => {
  it('fichas: reemplazo, orden y copia fiel', async () => {
    const s = make();
    expect(await s.listSnapshots()).toEqual([]);
    await s.replaceSnapshots([snap('BBB'), snap('AAA', { flags: ['x'] })], 1);
    expect(await s.listSnapshots()).toEqual([snap('AAA', { flags: ['x'] }), snap('BBB')]);
    await s.replaceSnapshots([snap('AAA', { netIncome: 7 })], 2);
    expect(await s.listSnapshots()).toEqual([snap('AAA', { netIncome: 7 })]);
  });
  it('categorías y meta', async () => {
    const s = make();
    await s.replaceSnapshots([snap('AAA'), snap('BBB')], 1);
    await s.setVerdict('AAA', 'barata', 1);
    await s.setVerdict('AAA', 'normal', 2);
    await s.setVerdict('BBB', 'sin_datos', 2);
    expect([...(await s.verdicts())].sort()).toEqual([
      ['AAA', 'normal'],
      ['BBB', 'sin_datos'],
    ]);
    await s.replaceSnapshots([snap('AAA')], 3); // BBB sale de la lista: su categoría también
    expect([...(await s.verdicts()).keys()]).toEqual(['AAA']);
    expect(await s.getMeta('k')).toBeUndefined();
    await s.setMeta('k', '1');
    await s.setMeta('k', '2');
    expect(await s.getMeta('k')).toBe('2');
  });
});

describe('adaptador SEC', () => {
  const json = {
    cik: 904851,
    entityName: 'YPF',
    facts: {
      'ifrs-full': {
        Revenue: {
          units: {
            ARS: [{ start: '2025-01-01', end: '2025-12-31', val: 26e12, form: '20-F', filed: '2026-03-26' }],
            USD: [{ start: '2025-01-01', end: '2025-12-31', val: 18448e6, form: '20-F', filed: '2026-03-26' }],
          },
        },
        OnlyPesos: { units: { ARS: [{ end: '2025-12-31', val: 1 }] } },
      },
      dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: '2025-12-31', val: 393312793, form: '20-F', filed: '2026-03-26' }] } } },
      'otra-taxonomia': { Revenue: { units: { USD: [{ end: '2025-12-31', val: 5 }] } } },
    },
  };
  it('junta taxonomías, usa SOLO dólares (nunca pesos) e ignora taxonomías desconocidas', () => {
    const { name, facts } = parseCompanyFacts(json);
    expect(name).toBe('YPF');
    expect(facts.Revenue).toEqual([{ start: '2025-01-01', end: '2025-12-31', val: 18448e6, form: '20-F', filed: '2026-03-26' }]);
    expect(facts.OnlyPesos).toBeUndefined();
    expect(facts.EntityCommonStockSharesOutstanding?.[0]?.val).toBe(393312793);
  });
  it('respuesta con otra forma: error parse', () => {
    expect(() => parseCompanyFacts({ hola: 1 })).toThrow(ProviderError);
  });
  it('exige un User-Agent con email y lo manda en el pedido', async () => {
    await expect(fetchCompanyFacts('21344', { userAgent: 'anonimo' })).rejects.toThrow(/email/);
    await expect(fetchCompanyFacts('abc', { userAgent: 'x a@b.c' })).rejects.toThrow(/CIK/);
    let seen: { url: string; ua: string | null } | undefined;
    const fetchFn = async (url: string, init?: RequestInit) => {
      seen = { url, ua: new Headers(init?.headers).get('user-agent') };
      return new Response(JSON.stringify(json), { status: 200 });
    };
    await fetchCompanyFacts('904851', { userAgent: 'Bot a@b.c', fetchFn });
    expect(seen).toEqual({ url: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000904851.json', ua: 'Bot a@b.c' });
  });
});

describe('adaptador Yahoo', () => {
  const chart = (closes: (number | null)[], price = 36.26) => ({
    chart: {
      result: [{ meta: { regularMarketPrice: price, regularMarketTime: 1_800_000_000, currency: 'USD' }, timestamp: closes.map((_, i) => 1_700_000_000 + i * 86400), indicators: { quote: [{ close: closes }] } }],
      error: null,
    },
  });
  it('descarta cierres nulos y convierte a ms', () => {
    const q = parseChart(chart([10, null, 12]));
    expect(q).toMatchObject({ price: 36.26, time: 1_800_000_000_000, currency: 'USD' });
    expect(q.closes).toEqual([
      { t: 1_700_000_000_000, close: 10 },
      { t: 1_700_172_800_000, close: 12 },
    ]);
  });
  it('sin resultados (ticker inexistente) o forma rara: error clasificado', () => {
    expect(() => parseChart({ chart: { result: null, error: { code: 'Not Found' } } })).toThrow(ProviderError);
    expect(() => parseChart({ x: 1 })).toThrow(/forma/);
  });
  it('bono a 10 años: % a fracción, con control de rango', async () => {
    const ok = async () => new Response(JSON.stringify(chart([4.9], 4.97)), { status: 200 });
    expect(await fetchTenYearYield({ fetchFn: ok })).toBeCloseTo(0.0497);
    const bad = async () => new Response(JSON.stringify(chart([497], 497)), { status: 200 });
    await expect(fetchTenYearYield({ fetchFn: bad })).rejects.toThrow(/fuera de rango/);
  });
});
