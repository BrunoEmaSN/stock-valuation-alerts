import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecFundamentals, normalizeCompanyFacts, padCik } from '../src/adapters/fundamentals/sec';
import { TiingoPrices, normalizeTiingo } from '../src/adapters/prices/tiingo';
import { YahooTenYear, normalizeChart } from '../src/adapters/prices/yahoo';
import { TreasuryTenYear, parseTreasuryCsv } from '../src/adapters/rates/treasury';
import { evaluateAll, type Sources } from '../src/app/evaluate-all';
import { AllSourcesFailed, firstOk } from '../src/app/fallback';
import { parseWatchlist } from '../src/app/watchlist-config';
import { ALERTS_CONFIG, VALUATION_CONFIG } from '../src/core/config';
import { planWatchlist, type Plan } from '../src/core/watchlist';
import { ProviderError } from '../src/ports/errors';
import type { FundamentalsPort, PricesPort, RatePort } from '../src/ports/sources';
import { asFacts, entry, makeCloses, makeFacts } from './valuation.fixtures';

const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

describe('SEC companyfacts', () => {
  const raw = {
    cik: 21344,
    entityName: 'X',
    facts: {
      dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: '2026-10-26', val: 4.3e9, accn: 'a', fy: 2026, fp: 'Q3', form: '10-Q', filed: '2026-10-28' }] } } },
      'us-gaap': {
        NetIncomeLoss: {
          units: {
            USD: [{ start: '2026-01-01', end: '2026-10-02', val: 12358e6, accn: 'a', fy: 2026, fp: 'Q3', form: '10-Q', filed: '2026-10-28', frame: 'x' }],
            EUR: [{ start: '2026-01-01', end: '2026-10-02', val: 1, form: '10-Q', filed: '2026-10-28' }],
          },
        },
        EffectiveIncomeTaxRate: { units: { pure: [{ end: '2026-10-02', val: 0.2, form: '10-Q', filed: '2026-10-28' }] } },
      },
      srt: { Algo: { units: { USD: [{ end: '2026-10-02', val: 1, form: '10-Q', filed: '2026-10-28' }] } } },
      'ifrs-full': { Revenue: { units: { ARS: [{ start: '2025-01-01', end: '2025-12-31', val: 9, form: '20-F', filed: '2026-03-26' }] } } },
    },
  };

  it('junta taxonomías y deja solo USD y acciones (sin campos extra)', () => {
    const f = normalizeCompanyFacts(raw);
    expect(Object.keys(f).sort()).toEqual(['EntityCommonStockSharesOutstanding', 'NetIncomeLoss']);
    expect(f.NetIncomeLoss).toEqual([{ start: '2026-01-01', end: '2026-10-02', val: 12358e6, form: '10-Q', filed: '2026-10-28' }]);
    expect(f.EntityCommonStockSharesOutstanding?.[0]).not.toHaveProperty('start');
  });

  it('un hecho inválido o una forma inesperada es error explícito (no se descarta en silencio)', () => {
    const bad = structuredClone(raw);
    (bad.facts['us-gaap'].NetIncomeLoss.units.USD[0] as { filed: string }).filed = '28/10/2026';
    expect(() => normalizeCompanyFacts(bad)).toThrow(/hecho inválido en us-gaap:NetIncomeLoss/);
    expect(() => normalizeCompanyFacts({ nada: 1 })).toThrow(ProviderError);
  });

  it('CIK con ceros a la izquierda; User-Agent obligatorio y enviado', async () => {
    expect(padCik('21344')).toBe('0000021344');
    expect(() => padCik('12a')).toThrow(/CIK inválido/);
    expect(() => new SecFundamentals({ userAgent: ' ' })).toThrow(/SEC_USER_AGENT/);
    const calls: { url: string; ua: string | null }[] = [];
    const sec = new SecFundamentals({
      userAgent: 'Nombre correo@example.com',
      fetchFn: async (url, init) => {
        calls.push({ url, ua: new Headers(init?.headers).get('user-agent') });
        return new Response(JSON.stringify(raw));
      },
    });
    await sec.companyFacts('21344');
    expect(calls).toEqual([{ url: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000021344.json', ua: 'Nombre correo@example.com' }]);
    // un salto de línea pegado al secreto no llega al encabezado
    const sec2 = new SecFundamentals({ userAgent: 'Nombre correo@example.com\n', fetchFn: async (url, init) => (calls.push({ url, ua: new Headers(init?.headers).get('user-agent') }), new Response(JSON.stringify(raw))) });
    await sec2.companyFacts('21344');
    expect(calls[1]?.ua).toBe('Nombre correo@example.com');
  });
});

describe('Yahoo', () => {
  // 2026-08-03 13:30 UTC = apertura en Nueva York; gmtoffset -14400 (EDT)
  const t0 = Date.parse('2026-08-03T13:30:00Z') / 1000;
  const chart = (over: Record<string, unknown> = {}) => ({
    chart: {
      result: [
        {
          meta: { currency: 'USD', gmtoffset: -14400 },
          timestamp: [t0, t0 + 86400, t0 + 2 * 86400],
          indicators: { quote: [{ close: [10, null, 12] }], adjclose: [{ adjclose: [9, null, 11] }] },
          events: { splits: { [t0 + 2 * 86400]: { date: t0 + 2 * 86400, numerator: 10, denominator: 1, splitRatio: '10:1' } } },
          ...over,
        },
      ],
      error: null,
    },
  });

  it('cierre ajustado por desdoblamientos (no adjclose), sin días nulos, fechas de la bolsa y desdoblamientos', () => {
    expect(normalizeChart(chart())).toEqual({
      closes: [
        { date: '2026-08-03', close: 10 },
        { date: '2026-08-05', close: 12 },
      ],
      splits: [{ date: '2026-08-05', ratio: 10 }],
    });
  });

  it('la fecha es la de la bolsa (gmtoffset), no la de UTC; desdoblamiento 3:2', () => {
    // 2026-08-04 02:00 UTC = 3 de agosto a las 22:00 en Nueva York
    const late = Date.parse('2026-08-04T02:00:00Z') / 1000;
    const r = normalizeChart(
      chart({ timestamp: [late], indicators: { quote: [{ close: [10] }] }, events: { splits: { x: { date: late, numerator: 3, denominator: 2 } } } }),
    );
    expect(r).toEqual({ closes: [{ date: '2026-08-03', close: 10 }], splits: [{ date: '2026-08-03', ratio: 1.5 }] });
  });

  it('otra moneda o forma inesperada: error de la fuente (pasa a la siguiente)', () => {
    expect(() => normalizeChart(chart({ meta: { currency: 'ARS', gmtoffset: 0 } }))).toThrow(/moneda ARS/);
    expect(() => normalizeChart({ chart: { result: [] } })).toThrow(ProviderError);
    expect(() => normalizeChart(chart({ timestamp: [t0] }))).toThrow(/distinto largo/);
    expect(() => normalizeChart(chart({ indicators: { quote: [{ close: [10, 0, 12] }] } }))).toThrow(/no positivo/);
  });

  it('^TNX: último dato <= asOf, en fracción', async () => {
    const tnx = {
      chart: { result: [{ meta: { currency: null, gmtoffset: -18000 }, timestamp: [t0, t0 + 86400], indicators: { quote: [{ close: [4.5, 4.6] }] } }] },
    };
    expect(await new YahooTenYear({ fetchFn: json(tnx) }).tenYear('2026-08-03')).toEqual({ date: '2026-08-03', value: 0.045 });
  });
});

describe('Tiingo', () => {
  it('lleva los cierres sin ajustar a la base actual con splitFactor (no usa adjClose)', () => {
    const rows = [
      { date: '2020-08-28T00:00:00.000Z', close: 400, adjClose: 1, splitFactor: 1 },
      { date: '2020-08-31T00:00:00.000Z', close: 105, adjClose: 1, splitFactor: 4 },
      { date: '2024-06-10T00:00:00.000Z', close: 12, adjClose: 1, splitFactor: 10 },
      { date: '2024-06-11T00:00:00.000Z', close: 13, adjClose: 1, splitFactor: 1 },
    ];
    expect(normalizeTiingo(rows)).toEqual({
      closes: [
        { date: '2020-08-28', close: 10 },
        { date: '2020-08-31', close: 10.5 },
        { date: '2024-06-10', close: 12 },
        { date: '2024-06-11', close: 13 },
      ],
      splits: [
        { date: '2020-08-31', ratio: 4 },
        { date: '2024-06-10', ratio: 10 },
      ],
    });
    expect(() => normalizeTiingo([{ date: '2020-01-01', close: -1, splitFactor: 1 }])).toThrow(ProviderError);
  });
});

describe('Tiingo (pedido)', () => {
  it('manda la clave en el encabezado, sin espacios ni saltos de línea', async () => {
    const seen: (string | null)[] = [];
    const t = new TiingoPrices({
      token: ' abc123\n',
      fetchFn: async (_url, init) => {
        seen.push(new Headers(init?.headers).get('authorization'));
        return new Response(JSON.stringify([{ date: '2026-12-17T00:00:00.000Z', close: 10, splitFactor: 1 }]));
      },
    });
    expect((await t.history('KO', '2026-12-01', '2026-12-17')).closes).toEqual([{ date: '2026-12-17', close: 10 }]);
    expect(seen).toEqual(['Token abc123']);
  });
});

describe('Tesoro', () => {
  const csv = 'Date,"1 Mo","10 Yr","30 Yr"\n12/17/2026,4.31,4.99,5.38\n12/16/2026,4.30,4.90,5.30\n12/15/2026,4.30,,5.29\n12/14/2026,4.30,4.85,5.29\n';
  it('último "10 Yr" con fecha <= asOf; celdas vacías no cuentan', () => {
    expect(parseTreasuryCsv(csv, '2026-12-16')).toEqual({ date: '2026-12-16', value: 0.049 });
    const r = parseTreasuryCsv(csv, '2026-12-15');
    expect(r?.date).toBe('2026-12-14');
    expect(r?.value).toBeCloseTo(0.0485, 12);
    expect(parseTreasuryCsv(csv, '2026-12-01')).toBeUndefined();
  });
  it('forma inesperada: error explícito', () => {
    expect(() => parseTreasuryCsv('Fecha,10 Yr\n', '2026-12-16')).toThrow(/columnas/);
    expect(() => parseTreasuryCsv('Date,"10 Yr"\n2026-12-16,4.9\n', '2026-12-16')).toThrow(/fecha inválida/);
    expect(() => parseTreasuryCsv('Date,"10 Yr"\n12/16/2026,abc\n', '2026-12-16')).toThrow(/tasa inválida/);
  });
  it('a principios de enero mira el año anterior', async () => {
    const urls: string[] = [];
    const t = new TreasuryTenYear({
      fetchFn: async (url) => {
        urls.push(url);
        return new Response(url.includes('/2027/') ? 'Date,"10 Yr"\n' : 'Date,"10 Yr"\n12/31/2026,4.95\n');
      },
    });
    expect(await t.tenYear('2027-01-01')).toEqual({ date: '2026-12-31', value: 0.0495 });
    expect(urls).toHaveLength(2);
  });
});

describe('fuentes en orden', () => {
  it('si la primera falla, usa la siguiente y anota la falla', async () => {
    const r = await firstOk('x', [
      { name: 'a', run: async () => Promise.reject(new ProviderError('a', 'rate_limited', 'HTTP 429', 429)) },
      { name: 'b', run: async () => 7 },
    ]);
    expect(r).toEqual({ value: 7, source: 'b', failures: [{ source: 'a', error: 'rate_limited 429' }] });
  });
  it('si fallan todas: AllSourcesFailed; un error que no es de la fuente (bug) se propaga', async () => {
    await expect(firstOk('precios de KO', [{ name: 'a', run: async () => Promise.reject(new ProviderError('a', 'network', 'x')) }])).rejects.toThrow(AllSourcesFailed);
    await expect(firstOk('x', [])).rejects.toThrow(/sin fuentes configuradas/);
    await expect(firstOk('x', [{ name: 'a', run: async () => Promise.reject(new TypeError('bug')) }])).rejects.toThrow(TypeError);
  });
});

describe('lista de seguimiento (config/watchlist.json)', () => {
  const ok = { ticker: 'KO', name: 'Coca-Cola', cik: '21344', primary: 'pe', sharesPerUnit: 1, riskPremium: 0.03 };
  it('la del repo es válida y arma un plan', () => {
    const list = parseWatchlist(JSON.parse(readFileSync(join(__dirname, '..', 'config', 'watchlist.json'), 'utf8')));
    expect(planWatchlist(list, [], ALERTS_CONFIG).ok).toBe(true);
  });
  it('escalones de acciones por unidad y errores explícitos', () => {
    expect(parseWatchlist({ stocks: [{ ...ok, sharesPerUnit: [{ value: 1 }, { since: '2026-08-01', value: 10 }] }] })[0]?.sharesPerUnit).toHaveLength(2);
    expect(() => parseWatchlist({ stocks: [{ ...ok, sharesPerUnit: [{ since: '2020-01-01', value: 1 }] }] })).toThrow(/primer escalón/);
    expect(() => parseWatchlist({ stocks: [{ ...ok, sharesPerUnit: [{ value: 1 }, { since: '2026-08-01', value: 2 }, { since: '2025-01-01', value: 3 }] }] })).toThrow(/ascendente/);
    expect(() => parseWatchlist({ stocks: [{ ...ok, primary: 'pb' }] })).toThrow(/stocks.0.primary/);
    expect(() => parseWatchlist({ stocks: [{ ...ok, extra: 1 }] })).toThrow();
    expect(() => parseWatchlist({ stocks: [{ ...ok, ticker: 'ko' }] })).toThrow(/ticker/);
  });
});

describe('evaluateAll', () => {
  const AS_OF = '2026-12-16';
  const facts = asFacts(makeFacts({ from: 2013, to: 2026, netIncome: () => 100 }));
  // percentil de hoy 33/120 = 0,275: "barata" solo si venía barata (histéresis)
  const prices = { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, '2026-12-15', 132), splits: [] };
  const fund: FundamentalsPort = { name: 'sec', companyFacts: async () => facts };
  const down = (name: string) => ({ name, history: async () => Promise.reject(new ProviderError(name, 'rate_limited', 'HTTP 429', 429)) }) satisfies PricesPort;
  const okPrices: PricesPort = { name: 'tiingo', history: async (t) => (t === 'MAL' ? Promise.reject(new ProviderError('tiingo', 'http', 'HTTP 404', 404)) : prices) };
  const rate: RatePort = { name: 'treasury', tenYear: async () => ({ date: AS_OF, value: 0.045 }) };
  const plan = planWatchlist(['KO', 'MAL', 'PEP'].map((t) => entry({ ticker: t })), [], ALERTS_CONFIG) as Extract<Plan, { ok: true }>;

  it('respaldo de precios, una acción que falla no afecta a las demás, cada resultado dice su fuente', async () => {
    const sources: Sources = { fundamentals: [fund], prices: [down('yahoo'), okPrices], rates: [rate] };
    const out = await evaluateAll(plan.entries, { KO: 'barata' }, AS_OF, sources, VALUATION_CONFIG);
    expect(out.results.map((r) => [r.ticker, r.ok])).toEqual([
      ['KO', true],
      ['MAL', false],
      ['PEP', true],
    ]);
    const ko = out.results[0];
    const pep = out.results[2];
    expect(ko?.ok && ko.evaluation.verdict).toBe('barata');
    expect(pep?.ok && pep.evaluation.verdict).toBe('normal');
    expect(out.diagnostics[0]).toEqual({ ticker: 'KO', facts: 'sec', prices: 'tiingo' });
    expect(out.diagnostics[1]?.error).toMatch(/precios de MAL: ninguna fuente respondió \(yahoo: rate_limited 429; tiingo: http 404\)/);
    expect(out.riskFree).toEqual({ date: AS_OF, value: 0.045, source: 'treasury' });
  });

  it('sin tasa solo falta el crecimiento implícito', async () => {
    const noRate: RatePort = { name: 'treasury', tenYear: async () => Promise.reject(new ProviderError('treasury', 'network', 'x')) };
    const out = await evaluateAll(plan.entries, {}, AS_OF, { fundamentals: [fund], prices: [okPrices], rates: [noRate] }, VALUATION_CONFIG);
    expect(out.riskFree).toBeNull();
    const ko = out.results[0];
    expect(ko?.ok && ko.evaluation.impliedGrowth).toBeNull();
    expect(ko?.ok && ko.evaluation.verdict).toBe('normal');
  });
});
