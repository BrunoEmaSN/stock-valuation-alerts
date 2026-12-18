import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecTickers, normalizeTickers } from '../src/adapters/fundamentals/sec';
import { newStateKey } from '../src/adapters/state/crypto';
import { FileStateStore } from '../src/adapters/state/files';
import type { Sources } from '../src/app/evaluate-all';
import { UnknownTicker, buildInformes, type InformesInput } from '../src/app/informe';
import { decodePedido, encodePedido } from '../src/app/pedido';
import { REPORT_CONFIG, VALUATION_CONFIG as CFG } from '../src/core/config';
import { buildInforme, defaultEntry } from '../src/core/report';
import { evaluate } from '../src/core/valuation/evaluate';
import { knownBefore } from '../src/core/valuation/facts';
import { financialTables } from '../src/core/valuation/tables';
import { ProviderError } from '../src/ports/errors';
import type { TickerDirectoryPort } from '../src/ports/sources';
import { asFacts, entry, makeCloses, makeFacts, type CompanySpec } from './valuation.fixtures';

const AS_OF = '2026-12-16';
const TODAY = '2026-12-15';
const company: CompanySpec = {
  from: 2013,
  to: 2026,
  netIncome: () => 100,
  capex: () => 50,
  extraFlows: {
    RevenueFromContractWithCustomerExcludingAssessedTax: () => 1000,
    ShareBasedCompensation: () => 10,
    IncreaseDecreaseInAccountsReceivable: () => 5,
    IncreaseDecreaseInAccountsPayable: () => 3,
  },
};
const facts = asFacts(makeFacts(company));
const prices = { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, TODAY, 150), splits: [] };

const LIST = [entry({ ticker: 'AAA', cik: '1' }), entry({ ticker: 'BBB', cik: '2' }), entry({ ticker: 'CCC', cik: '3' })];

function fakeSources(opts: { noPrice?: string[]; noFacts?: string[]; noRate?: boolean } = {}): Sources & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fundamentals: [
      {
        name: 'sec',
        companyFacts: async (cik) => {
          asked.push(cik);
          if (opts.noFacts?.includes(cik)) throw new ProviderError('sec', 'http', 'HTTP 404', 404);
          return facts;
        },
      },
    ],
    prices: [
      {
        name: 'yahoo',
        history: async (t) => {
          if (opts.noPrice?.includes(t)) throw new ProviderError('yahoo', 'rate_limited', 'HTTP 429', 429);
          return prices;
        },
      },
    ],
    rates: [
      {
        name: 'treasury',
        tenYear: async () => {
          if (opts.noRate) throw new ProviderError('treasury', 'http', 'HTTP 500', 500);
          return { date: AS_OF, value: 0.045 };
        },
      },
    ],
  };
}

const directory: TickerDirectoryPort = {
  name: 'sec',
  lookup: async (t) => (t === 'ZZZ' ? { cik: '99', name: 'Zeta Corp' } : t === 'BRK-B' ? { cik: '1067983', name: 'BERKSHIRE HATHAWAY INC' } : undefined),
};

const input = (over: Partial<InformesInput> = {}): InformesInput => ({ list: LIST, wholeList: true, asOf: AS_OF, sources: fakeSources(), directory, ...over });

describe('informe (núcleo)', () => {
  it('tablas con las cifras presentadas antes del día del precio y DCF que suma el valor intrínseco', () => {
    const e = entry();
    const evaluation = evaluate({ entry: e, facts, prices, riskFree: 0.045, asOf: AS_OF }, CFG);
    const inf = buildInforme({ entry: e, inList: true, facts, evaluation, asOf: AS_OF, sources: { facts: 'sec', prices: 'yahoo', rate: 'treasury' } }, CFG, REPORT_CONFIG);
    expect(inf).toMatchObject({ v: 2, ticker: 'TEST', inList: true, primary: 'pe', riskPremium: 0.03, asOf: AS_OF });
    expect(inf.tables).toEqual(financialTables(knownBefore(facts, TODAY), CFG, REPORT_CONFIG));
    if (!evaluation.intrinsic?.ok) throw new Error('sin valor');
    expect(inf.dcf?.equityValue).toBeCloseTo(evaluation.intrinsic.value.equityValue, 6);
    expect(inf.dcf?.rows).toHaveLength(CFG.intrinsic.projectionYears);
  });

  it('sin precio: sin evaluación ni DCF, las tablas con lo presentado antes del día evaluado', () => {
    const inf = buildInforme({ entry: entry(), inList: true, facts, asOf: AS_OF, sources: { facts: 'sec' } }, CFG, REPORT_CONFIG);
    expect(inf.evaluation).toBeUndefined();
    expect(inf.dcf).toBeUndefined();
    expect(inf.tables).toEqual(financialTables(knownBefore(facts, AS_OF), CFG, REPORT_CONFIG));
  });

  it('ticker de fuera de la lista: valores por defecto', () => {
    expect(defaultEntry('ZZZ', '99', 'Zeta', REPORT_CONFIG)).toEqual({ ticker: 'ZZZ', name: 'Zeta', cik: '99', primary: 'pe', sharesPerUnit: 1, riskPremium: 0.03 });
  });
});

describe('informes a pedido (app)', () => {
  it('en GitHub regenera toda la lista; un pedido de la lista no agrega nada', async () => {
    const out = await buildInformes(input({ requested: 'bbb' }), CFG, REPORT_CONFIG);
    expect(out.informes.map((i) => i.ticker)).toEqual(['AAA', 'BBB', 'CCC']);
    expect(out.informes.every((i) => i.inList)).toBe(true);
    expect(out.informes[0]!.evaluation?.intrinsic?.ok).toBe(true);
  });

  it('pedido de fuera de la lista: se suma con los valores por defecto y el CIK del listado de la SEC', async () => {
    const src = fakeSources();
    const out = await buildInformes(input({ requested: 'ZZZ', sources: src }), CFG, REPORT_CONFIG);
    expect(out.informes.map((i) => i.ticker)).toEqual(['AAA', 'BBB', 'CCC', 'ZZZ']);
    expect(out.informes[3]).toMatchObject({ inList: false, cik: '99', name: 'Zeta Corp', riskPremium: 0.03 });
    expect(src.asked).toEqual(['1', '2', '3', '99']);
  });

  it('en local, solo el pedido', async () => {
    const out = await buildInformes(input({ requested: 'ZZZ', wholeList: false }), CFG, REPORT_CONFIG);
    expect(out.informes.map((i) => i.ticker)).toEqual(['ZZZ']);
    await expect(buildInformes(input({ wholeList: false }), CFG, REPORT_CONFIG)).rejects.toThrow(/nada que generar/);
  });

  it('sin pedido en GitHub: solo la lista', async () => {
    expect((await buildInformes(input(), CFG, REPORT_CONFIG)).informes).toHaveLength(3);
  });

  it('clases con punto o guion (BRK.B = BRK-B)', async () => {
    const out = await buildInformes(input({ requested: 'brk.b', wholeList: false }), CFG, REPORT_CONFIG);
    expect(out.informes[0]!.ticker).toBe('BRK-B');
  });

  it('ticker desconocido o inválido: error explícito', async () => {
    await expect(buildInformes(input({ requested: 'NOPE' }), CFG, REPORT_CONFIG)).rejects.toBeInstanceOf(UnknownTicker);
    await expect(buildInformes(input({ requested: '../etc' }), CFG, REPORT_CONFIG)).rejects.toThrow(/ticker inválido/);
  });

  it('sin precio: informe sin evaluación; sin balances: sin informe; las demás siguen', async () => {
    const out = await buildInformes(input({ sources: fakeSources({ noPrice: ['AAA'], noFacts: ['2'] }) }), CFG, REPORT_CONFIG);
    expect(out.informes.map((i) => i.ticker)).toEqual(['AAA', 'CCC']);
    expect(out.informes[0]!.evaluation).toBeUndefined();
    expect(out.informes[0]!.sources).toEqual({ facts: 'sec', rate: 'treasury' });
    expect(out.withoutPrice).toEqual(['AAA']);
    expect(out.failed.map((f) => f.ticker)).toEqual(['BBB']);
    expect(out.informes[1]!.evaluation?.verdict).toBeDefined();
  });

  it('sin tasa: el valor intrínseco dice por qué y las tablas siguen', async () => {
    const out = await buildInformes(input({ sources: fakeSources({ noRate: true }) }), CFG, REPORT_CONFIG);
    expect(out.informes[0]!.evaluation?.intrinsic).toMatchObject({ ok: false, reason: { kind: 'no_rate' } });
    expect(out.informes[0]!.dcf).toBeUndefined();
    expect(out.informes[0]!.tables.years.length).toBeGreaterThan(0);
  });

  it('usa la categoría anterior (histéresis), igual que la corrida diaria', async () => {
    // percentil 33/120 = 0,275: normal sin historia, barata si venía barata
    const p132 = { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, TODAY, 132), splits: [] };
    const src = { ...fakeSources(), prices: [{ name: 'yahoo', history: async () => p132 }] };
    const out = await buildInformes(input({ sources: src, previous: { AAA: 'barata' } }), CFG, REPORT_CONFIG);
    expect(out.informes.map((i) => i.evaluation?.verdict)).toEqual(['barata', 'normal', 'normal']);
  });
});

describe('pedido cifrado', () => {
  const key = newStateKey();

  it('ida y vuelta; dos pedidos iguales no se pueden relacionar; el largo no delata el ticker', async () => {
    const a = await encodePedido('msft', key);
    const b = await encodePedido('MSFT', key);
    expect(a).not.toBe(b);
    expect(await decodePedido(a, key)).toBe('MSFT');
    expect((await encodePedido('A', key)).length).toBe((await encodePedido('ABCDEFGHIJ', key)).length);
  });

  it('otra clave o pedido alterado: error explícito', async () => {
    const a = await encodePedido('MSFT', key);
    await expect(decodePedido(a, newStateKey())).rejects.toThrow(/descifrar/);
    await expect(decodePedido(`${a.slice(0, -4)}AAAA`, key)).rejects.toThrow();
  });

  it('vacío = solo la lista; ticker a la vista (corrida a mano); basura = error', async () => {
    expect(await decodePedido(undefined, key)).toBeUndefined();
    expect(await decodePedido('  ', key)).toBeUndefined();
    expect(await decodePedido(' aapl ', key)).toBe('AAPL');
    await expect(decodePedido('rm -rf /', key)).rejects.toThrow(/pedido inválido/);
    await expect(encodePedido('../x', key)).rejects.toThrow(/ticker inválido/);
  });
});

describe('listado de tickers de la SEC', () => {
  const raw = {
    '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
    '1': { cik_str: 1067983, ticker: 'BRK-B', title: 'BERKSHIRE HATHAWAY INC' },
    '2': { cik_str: 999, ticker: 'aapl', title: 'Otra' },
  };

  it('mapa TICKER → empresa; ante repetidos gana el primero', () => {
    const m = normalizeTickers(raw);
    expect(m.get('AAPL')).toEqual({ cik: '320193', name: 'Apple Inc.' });
    expect(m.size).toBe(2);
    expect(() => normalizeTickers({ '0': { cik_str: 'x', ticker: 'A', title: 'B' } })).toThrow(ProviderError);
  });

  it('una sola descarga; acepta el punto de las clases; exige User-Agent', async () => {
    let calls = 0;
    const t = new SecTickers({
      userAgent: 'Nombre correo@ejemplo.com',
      fetchFn: async (_u, init) => {
        calls++;
        expect(new Headers(init?.headers).get('user-agent')).toBe('Nombre correo@ejemplo.com');
        return new Response(JSON.stringify(raw));
      },
    });
    expect(await t.lookup('brk.b')).toEqual({ cik: '1067983', name: 'BERKSHIRE HATHAWAY INC' });
    expect(await t.lookup('NOPE')).toBeUndefined();
    expect(calls).toBe(1);
    expect(() => new SecTickers({ userAgent: ' ' })).toThrow(ProviderError);
  });
});

describe('guardar informes en la rama estado', () => {
  it('informes/<TICKER>.json; un ticker que no sirve como nombre de archivo es error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'informes-'));
    const store = new FileStateStore(dir, newStateKey());
    const inf = buildInforme({ entry: entry({ ticker: 'BRK-B' }), inList: false, facts, asOf: AS_OF, sources: { facts: 'sec' } }, CFG, REPORT_CONFIG);
    await store.saveInformes([inf]);
    expect(await readdir(join(dir, 'informes'))).toEqual(['BRK-B.json']);
    expect(JSON.parse(await readFile(join(dir, 'informes', 'BRK-B.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(inf)));
    await expect(store.saveInformes([{ ...inf, ticker: '../x' }])).rejects.toThrow(/nombre de archivo/);
  });
});
