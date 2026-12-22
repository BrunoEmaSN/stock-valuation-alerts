import { afterEach, describe, expect, it, vi } from 'vitest';
import { GithubWorkflow } from '../src/adapters/github';
import { newStateKey } from '../src/adapters/state/crypto';
import { informeSchema } from '../src/adapters/state/schemas';
import { handleCommand, type CommandDeps } from '../src/app/command';
import { avisoPedido } from '../src/app/informe-aviso';
import { serveInforme } from '../src/app/informe-page';
import { decodePedido } from '../src/app/pedido';
import { REPORT_CONFIG, VALUATION_CONFIG as CFG } from '../src/core/config';
import { buildInforme, type Informe } from '../src/core/report';
import { pct } from '../src/core/alerts/format';
import type { PeopleData } from '../src/core/insiders';
import { errorPage, informePage } from '../src/core/report-page';
import { evaluate } from '../src/core/valuation/evaluate';
import worker, { type Env } from '../src/index';
import { ProviderError } from '../src/ports/errors';
import type { NotifierPort, SendOptions } from '../src/ports/notify';
import type { WorkflowPort } from '../src/ports/workflow';
import { asFacts, entry, makeCloses, makeFacts, type CompanySpec } from './valuation.fixtures';

const AS_OF = '2026-12-16';
const TODAY = '2026-12-15';
const SHA = 'a'.repeat(40);
const company = (scale = 1): CompanySpec => ({
  from: 2013,
  to: 2026,
  netIncome: () => 100 * scale,
  operatingIncome: () => 150 * scale,
  da: () => 20 * scale,
  ocf: () => 120 * scale,
  capex: () => 50 * scale,
  pretax: () => (100 * scale) / 0.79,
  tax: () => (100 * scale) / 0.79 - 100 * scale,
  shares: () => 10 * scale,
  debt: () => 200 * scale,
  cash: () => 50 * scale,
  equity: () => 500 * scale,
  extraFlows: {
    RevenueFromContractWithCustomerExcludingAssessedTax: () => 1000 * scale,
    ShareBasedCompensation: () => 10 * scale,
    IncreaseDecreaseInAccountsReceivable: () => 5 * scale,
    IncreaseDecreaseInAccountsPayable: () => 3 * scale,
  },
});

function informe(opts: { name?: string; price?: number; noPrice?: boolean; inList?: boolean; scale?: number; facts?: CompanySpec; people?: PeopleData } = {}): Informe {
  const e = entry({ ticker: 'MSFT', name: opts.name ?? 'Microsoft Corporation' });
  const facts = asFacts(makeFacts(opts.facts ?? company(opts.scale)));
  const evaluation = opts.noPrice
    ? undefined
    : evaluate({ entry: e, facts, prices: { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, TODAY, opts.price ?? 150), splits: [] }, riskFree: 0.045, asOf: AS_OF }, CFG);
  return buildInforme({ entry: e, inList: opts.inList ?? true, facts, ...(evaluation ? { evaluation } : {}), asOf: AS_OF, sources: { facts: 'sec', ...(evaluation ? { prices: 'yahoo', rate: 'treasury' } : {}) }, ...(opts.people ? { people: opts.people } : {}) }, CFG, REPORT_CONFIG);
}

describe('página del informe (núcleo)', () => {
  it('arriba solo precio, valor y margen; las tablas plegadas; sin JavaScript', () => {
    const inf = informe();
    const html = informePage(inf);
    const iv = inf.evaluation?.intrinsic;
    if (!iv?.ok) throw new Error('sin valor');
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).not.toMatch(/<script|\son\w+=|javascript:/i);
    expect(html).toContain('<span>Valor intrínseco</span>');
    expect(html).toContain(`class="kpi ${iv.value.margin >= 0 ? 'pos' : 'neg'}"`);
    expect(html.match(/<details>/g)).toHaveLength(7);
    expect(html).not.toContain('<details open');
    for (const s of ['Resultados', 'Retorno sobre el capital invertido', 'Flujo de caja libre', '¿Dónde fue el flujo libre?', 'Gestión del capital', 'Cómo se llega al valor (DCF)', 'Supuestos y avisos']) {
      expect(html).toContain(`<summary>${s.replace('¿', '¿')}</summary>`);
    }
    expect(html).toContain('<th scope="col">12/2025</th>');
    expect(html).toContain('<th scope="row">− Valores negociables</th>');
    expect(html).toContain('<th scope="row">Tasa de reinversión (con adquisiciones)</th>');
  });

  it('columna de medianas solo en la asignación del flujo libre y en la gestión', () => {
    const html = informePage(informe());
    expect(html.match(/<th scope="col" class="med">Mediana 2016-2025<\/th>/g)).toHaveLength(2);
    expect(html).toContain('<th scope="row">Cobertura de intereses (EBIT / intereses)</th>');
    // la empresa de prueba: pagos en acciones 10 / ganancia 100
    expect(html).toMatch(/Pagos en acciones \/ ganancia neta<\/th>(<td>10 %<\/td>){10}<td class="med">10 %<\/td>/);
    expect(html).toMatch(/Deuda neta \/ EBITDA<\/th><td>0,9×<\/td>/);
  });

  it('sin adquisiciones en el formato estándar: lo avisa (el total puede quedar corto)', () => {
    expect(informePage(informe())).toContain('Adquisiciones: la empresa no las informa con el concepto estándar');
    const withAcq = informe({ facts: { ...company(), extraFlows: { ...company().extraFlows, PaymentsToAcquireBusinessesNetOfCashAcquired: () => 5 } } });
    expect(informePage(withAcq)).not.toContain('Adquisiciones: la empresa no las informa');
    // si las informa algunos años (otros no compró nada o no lo informó), no se avisa
    const someYears = { ...withAcq, tables: { ...withAcq.tables, years: withAcq.tables.years.map((r, i) => (i < 8 ? { ...r, allocation: { ...r.allocation, acquisitions: null } } : r)) } };
    expect(informePage(someYears)).not.toContain('Adquisiciones: la empresa no las informa');
  });

  it('modo anterior: las etiquetas de la tabla cambian con el parámetro', () => {
    const inf = informe();
    const html = informePage({ ...inf, tables: { ...inf.tables, deducts: 'cash', reinvestmentIncludesAcquisitions: false } });
    expect(html).toContain('<th scope="row">− Caja e inversiones</th>');
    expect(html).toContain('<th scope="row">Tasa de reinversión</th>');
  });

  it('precio por encima del valor: margen negativo en rojo', () => {
    const html = informePage(informe({ price: 5000 }));
    expect(html).toContain('class="kpi neg"');
  });

  it('escapa todo dato variable', () => {
    const html = informePage(informe({ name: '<img src=x onerror=alert(1)> & Cía' }));
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; Cía');
    expect(html).not.toContain('<img');
  });

  it('montos en millones o en miles de millones según el tamaño', () => {
    expect(informePage(informe())).toContain('Resultados (USD)');
    expect(informePage(informe({ scale: 1e5 }))).toContain('Resultados (millones de USD)');
    expect(informePage(informe({ scale: 1e8 }))).toContain('Resultados (miles de millones de USD)');
  });

  it('sin precio: lo dice y muestra las tablas igual, sin DCF', () => {
    const html = informePage(informe({ noPrice: true }));
    expect(html).toContain('Sin precio hoy');
    expect(html).toContain('<summary>Resultados</summary>');
    expect(html).not.toContain('Cómo se llega al valor');
  });

  it('sin valor intrínseco: el motivo; fuera de la lista: la aclaración; los datos que faltan con "—"', () => {
    const html = informePage(informe({ inList: false, facts: { ...company(), ocf: () => 10 } }));
    expect(html).toContain('Valor intrínseco: sin valor (flujo de caja libre ≤ 0)');
    expect(html).toContain('fuera de tu lista');
    expect(html).toContain('No está en tu lista de seguimiento');
    // adquisiciones, recompras y dividendos no están en la empresa de prueba
    expect(html).toContain('<td>—</td>');
  });

  it('sin ejercicios anuales: lo dice', () => {
    const inf = { ...informe({ noPrice: true }), tables: { ...informe().tables, years: [] } };
    expect(informePage(inf)).toContain('La SEC no tiene ejercicios anuales');
  });

  it('porcentajes que redondean a 0 no muestran el signo', () => {
    expect(pct(-0.004)).toBe('0 %');
    expect(pct(0.004)).toBe('0 %');
    expect(pct(-0.006)).toBe('-1 %');
  });

  it('página de error escapada', () => {
    expect(errorPage('<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('el informe que escribe el workflow pasa la validación del Worker (con y sin precio)', () => {
    for (const inf of [informe(), informe({ noPrice: true }), informe({ inList: false })]) {
      expect(informeSchema.parse(JSON.parse(JSON.stringify(inf)))).toEqual(inf);
    }
    expect(() => informeSchema.parse({ ...informe(), ticker: '../x' })).toThrow();
  });

  it('CPU: validar y armar la página de un informe de 10 años lleva pocos milisegundos', () => {
    const json = JSON.stringify(informe());
    const t0 = performance.now();
    const n = 20;
    for (let i = 0; i < n; i++) informePage(informeSchema.parse(JSON.parse(json)));
    const ms = (performance.now() - t0) / n;
    // límite del plan gratuito de Workers: 10 ms por pedido (medido en Node, no en Cloudflare)
    expect(ms).toBeLessThan(5);
  });
});

const PEOPLE: PeopleData = {
  insiders: {
    ok: true,
    value: [
      {
        accession: 'a1',
        filed: '2026-10-15',
        ownerCik: '7',
        ownerName: 'Pérez <Juan>',
        title: 'EVP & CFO',
        plan10b5: true,
        transactions: [{ date: '2026-10-13', code: 'S', shares: 10_000, price: 500, acquired: false, ownedAfter: 50_000, holding: 'D' }],
      },
      {
        accession: 'a2',
        filed: '2026-11-15',
        ownerCik: '8',
        ownerName: 'Gómez Ana',
        title: 'Director',
        plan10b5: false,
        transactions: [{ date: '2026-11-13', code: 'P', shares: 100, price: 450, acquired: true, ownedAfter: 100, holding: 'D' }],
      },
    ],
  },
  reports: { ok: true, value: [{ filed: '2026-11-05', items: ['5.02'], url: 'https://www.sec.gov/x/8k.htm' }, { filed: '2026-10-28', items: ['2.02'], url: 'https://www.sec.gov/x/r.htm' }] },
  profile: {
    ok: true,
    value: { generated: '2026-12-10', model: 'openai/gpt-oss-120b', text: '- **Ana** es CEO <script>alert(1)</script>\n\n- Antes, CFO.', sources: [{ title: 'Oficial & <b>', url: 'https://empresa.example/a?b=1&c=2' }] },
  },
};

describe('equipo directivo en la página (§6.7)', () => {
  it('trayectoria escapada (la IA no puede meter HTML), con aviso de IA y fuentes como enlaces', () => {
    const html = informePage(informe({ people: PEOPLE }));
    expect(html).toContain('<summary>Equipo directivo</summary>');
    expect(html).toContain('<li><b>Ana</b> es CEO &lt;script&gt;alert(1)&lt;/script&gt;</li><li>Antes, CFO.</li>');
    expect(html).not.toMatch(/<script|\son\w+=/i);
    expect(html).toContain('Escrito por IA (openai/gpt-oss-120b, con búsqueda web) el 10/12/2026');
    expect(html).toContain('<a href="https://empresa.example/a?b=1&amp;c=2" rel="noopener noreferrer nofollow">Oficial &amp; &lt;b&gt;</a>');
  });

  it('compras y ventas: totales, plan aparte, tabla por directivo y % de la empresa', () => {
    const html = informePage(informe({ people: PEOPLE }));
    expect(html).toContain('Compras y ventas en el mercado (formulario 4, del 16/12/2025 al 16/12/2026)');
    expect(html).toContain('Compraron: 100 acciones (USD 45.000) en 1 operación(es).');
    expect(html).toContain('Vendieron: nada.');
    expect(html).toContain('Vendieron con un plan programado (10b5-1): 10.000 acciones (USD 5,00 M) en 1 operación(es).');
    expect(html).toContain('<th scope="row">Pérez &lt;Juan&gt;</th><td class="l">EVP &amp; CFO</td><td>—</td><td>—</td><td>USD 5,00 M</td><td>50.000</td>');
    // empresa de prueba: 10 acciones en circulación por año ⇒ 50.100 / 10
    expect(html).toMatch(/Entre todos tienen 50\.100 acciones = 501\.000,000 % de las acciones en circulación/);
  });

  it('8-K: solo los del ítem 5.02, con enlace; sin ninguno, lo dice', () => {
    const html = informePage(informe({ people: PEOPLE }));
    expect(html).toContain('<li>05/11/2026: <a href="https://www.sec.gov/x/8k.htm" rel="noopener noreferrer nofollow">documento de la SEC</a></li>');
    expect(html).not.toContain('r.htm');
    expect(informePage(informe({ people: { ...PEOPLE, reports: { ok: true, value: [] } } }))).toContain('Ninguno en el período.');
  });

  it('una parte que falla muestra su motivo y no tapa las otras', () => {
    const html = informePage(informe({ people: { insiders: { ok: false, reason: '[sec] network: <x>' }, reports: PEOPLE.reports, profile: { ok: false, reason: 'sin clave de Groq (GROQ_API_KEY)' } } }));
    expect(html).toContain('<p class="warn">No disponible: [sec] network: &lt;x&gt;.</p>');
    expect(html).toContain('No disponible: sin clave de Groq (GROQ_API_KEY).');
    expect(html).toContain('documento de la SEC');
  });

  it('sin la sección (informe sin equipo directivo): no aparece', () => {
    expect(informePage(informe())).not.toContain('Equipo directivo');
  });

  it('pasa la validación del Worker; URLs raras o texto largo, no', () => {
    const inf = informe({ people: PEOPLE });
    expect(informeSchema.parse(JSON.parse(JSON.stringify(inf)))).toEqual(inf);
    const bad = JSON.parse(JSON.stringify(inf));
    bad.people.profile.value.sources[0].url = 'javascript:alert(1)';
    expect(() => informeSchema.parse(bad)).toThrow();
    const long = JSON.parse(JSON.stringify(inf));
    long.people.profile.value.text = 'x'.repeat(4001);
    expect(() => informeSchema.parse(long)).toThrow();
  });
});

describe('GET /informe (Worker)', () => {
  const fetchFor = (body: unknown, status = 200) => {
    const urls: string[] = [];
    return { urls, fetchFn: async (u: string) => (urls.push(u), new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) };
  };
  const get = (q: string) => new URL(`https://w/informe${q}`);

  it('con commit: lee ese commit (sin versiones viejas en caché) y devuelve la página con CSP', async () => {
    const f = fetchFor(informe());
    const res = await serveInforme(get(`?t=msft&v=${SHA}`), { repo: 'o/r', fetchFn: f.fetchFn });
    expect(res.status).toBe(200);
    expect(f.urls).toEqual([`https://raw.githubusercontent.com/o/r/${SHA}/informes/MSFT.json`]);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('content-security-policy')).not.toContain('script-src');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(await res.text()).toContain('MSFT');
  });

  it('sin commit: la rama estado, sin caché larga', async () => {
    const f = fetchFor(informe());
    const res = await serveInforme(get('?t=MSFT'), { repo: 'o/r', fetchFn: f.fetchFn });
    expect(f.urls[0]).toBe('https://raw.githubusercontent.com/o/r/estado/informes/MSFT.json');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('parámetros inválidos: 400 sin pedir nada', async () => {
    const f = fetchFor(informe());
    for (const q of ['', '?t=../x', '?t=MSFT&v=main', '?t=MSFT&v=../../x']) {
      expect((await serveInforme(get(q), { repo: 'o/r', fetchFn: f.fetchFn })).status).toBe(400);
    }
    expect(f.urls).toEqual([]);
  });

  it('sin informe: 404 que dice cómo pedirlo; GitHub caído o forma rara: 502', async () => {
    const r404 = await serveInforme(get('?t=KO'), { repo: 'o/r', fetchFn: fetchFor('no', 404).fetchFn });
    expect(r404.status).toBe(404);
    expect(await r404.text()).toContain('/informe KO');
    expect((await serveInforme(get('?t=KO'), { repo: 'o/r', fetchFn: fetchFor('x', 500).fetchFn })).status).toBe(502);
    expect((await serveInforme(get('?t=KO'), { repo: 'o/r', fetchFn: fetchFor({ v: 2 }).fetchFn })).status).toBe(502);
    // el archivo de otro ticker
    expect((await serveInforme(get('?t=KO'), { repo: 'o/r', fetchFn: fetchFor(informe()).fetchFn })).status).toBe(502);
  });
});

class Recorder implements NotifierPort {
  sent: string[] = [];
  async send(text: string, _o?: SendOptions) {
    this.sent.push(text);
    return { messageId: 1 };
  }
  async answerCallback() {}
  async clearButtons() {}
}

describe('comando /informe (Worker)', () => {
  const KEY = newStateKey();
  const msg = (text: string, chat = 42, from = 7) => ({ update_id: 1, message: { chat: { id: chat }, from: { id: from }, text } });
  function deps(over: Partial<CommandDeps> = {}) {
    const n = new Recorder();
    const pedidos: string[] = [];
    const workflow: WorkflowPort = { dispatchInforme: async (p) => void pedidos.push(p), dispatchDiario: async () => undefined };
    return { n, pedidos, d: { chatId: '42', stateKey: KEY, notifier: n, workflow, ...over } as CommandDeps };
  }

  it('lanza el workflow con el ticker cifrado y avisa', async () => {
    const { n, pedidos, d } = deps();
    expect(await handleCommand(msg('/informe msft'), d)).toBe('requested');
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]).not.toContain('MSFT');
    expect(await decodePedido(pedidos[0], KEY)).toBe('MSFT');
    expect(n.sent[0]).toContain('<b>MSFT</b>');
  });

  it('con el nombre del bot y clases con punto', async () => {
    const { pedidos, d } = deps();
    await handleCommand(msg('/informe@mi_bot brk.b'), d);
    expect(await decodePedido(pedidos[0], KEY)).toBe('BRK-B');
  });

  it('otro chat u otro usuario (si hay filtro): ni contesta', async () => {
    const a = deps();
    expect(await handleCommand(msg('/informe MSFT', 99), a.d)).toBe('ignored');
    const b = deps({ allowedUserId: '7' });
    expect(await handleCommand(msg('/informe MSFT', 42, 8), b.d)).toBe('ignored');
    expect(await handleCommand(msg('/informe MSFT', 42, 7), b.d)).toBe('requested');
    expect([...a.n.sent, ...a.pedidos]).toEqual([]);
  });

  it('sin ticker o inválido: ayuda, sin lanzar nada; otro comando: ayuda; texto común: nada', async () => {
    const { n, pedidos, d } = deps();
    expect(await handleCommand(msg('/informe'), d)).toBe('invalid');
    expect(await handleCommand(msg('/informe <script>'), d)).toBe('invalid');
    expect(await handleCommand(msg('/informe MSFT AAPL'), d)).toBe('help');
    expect(await handleCommand(msg('/start'), d)).toBe('help');
    expect(await handleCommand(msg('hola'), d)).toBe('ignored');
    expect(await handleCommand({ update_id: 1 }, d)).toBe('ignored');
    expect(pedidos).toEqual([]);
    expect(n.sent.every((t) => !t.includes('<script>'))).toBe(true);
  });

  it('GitHub no acepta: avisa sin detalles', async () => {
    const { n, d } = deps({ workflow: { dispatchInforme: async () => Promise.reject(new ProviderError('github', 'http', 'HTTP 401', 401)), dispatchDiario: async () => undefined } });
    expect(await handleCommand(msg('/informe MSFT'), d)).toBe('dispatch_failed');
    expect(n.sent[0]).toContain('No pude pedir el informe');
  });
});

describe('lanzar el workflow (adaptador de GitHub)', () => {
  it('POST a workflow_dispatch con token, User-Agent y el pedido; 204 = ok', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const gh = new GithubWorkflow({ repo: 'o/r', token: ' tok ', fetchFn: async (url, init) => (calls.push({ url, init: init ?? {} }), new Response(null, { status: 204 })) });
    await gh.dispatchInforme('v1:abc');
    expect(calls[0]?.url).toBe('https://api.github.com/repos/o/r/actions/workflows/informe.yml/dispatches');
    const h = new Headers(calls[0]?.init.headers);
    expect(h.get('authorization')).toBe('Bearer tok');
    expect(h.get('user-agent')).toBeTruthy();
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ ref: 'main', inputs: { pedido: 'v1:abc' } });
  });

  it('errores clasificados y sin el token', async () => {
    const gh = (status: number) => new GithubWorkflow({ repo: 'o/r', token: 'SECRETO', fetchFn: async () => new Response('x', { status }) });
    await expect(gh(401).dispatchInforme('p')).rejects.toMatchObject({ kind: 'http', status: 401 });
    await expect(gh(429).dispatchInforme('p')).rejects.toMatchObject({ kind: 'rate_limited' });
    const err = await gh(404).dispatchInforme('p').catch((e: Error) => e);
    expect(String(err)).not.toContain('SECRETO');
    const down = new GithubWorkflow({ repo: 'o/r', token: 't', fetchFn: async () => Promise.reject(new Error('ECONNRESET SECRETO')) });
    await expect(down.dispatchInforme('p')).rejects.toMatchObject({ kind: 'network' });
    expect(() => new GithubWorkflow({ repo: 'mal', token: 't' })).toThrow(ProviderError);
    expect(() => new GithubWorkflow({ repo: 'o/r', token: ' ' })).toThrow(ProviderError);
  });
});

describe('aviso del workflow con el enlace', () => {
  const o = { workerUrl: 'https://w.example.workers.dev/', commit: SHA };
  it('enlace fijado al commit; desconocido y sin balances, con su motivo', () => {
    expect(avisoPedido({ ticker: 'BRK-B', status: 'ok' }, o)).toBe(`📊 Informe de <b>BRK-B</b> listo: <a href="https://w.example.workers.dev/informe?t=BRK-B&amp;v=${SHA}">abrir</a>`);
    expect(avisoPedido({ ticker: 'NOPE', status: 'unknown' }, o)).toContain('La SEC no conoce el ticker <b>NOPE</b>');
    expect(avisoPedido({ ticker: 'SPY', status: 'no_facts' }, o)).toContain('No pude bajar los balances de <b>SPY</b>');
  });
  it('datos raros: error explícito', () => {
    expect(() => avisoPedido({ ticker: '<b>', status: 'ok' }, o)).toThrow();
    expect(() => avisoPedido({ ticker: 'MSFT', status: 'ok' }, { ...o, workerUrl: 'http://w' })).toThrow(/https/);
    expect(() => avisoPedido({ ticker: 'MSFT', status: 'ok' }, { ...o, workerUrl: 'https://w/x"><script>' })).toThrow();
    expect(() => avisoPedido({ ticker: 'MSFT', status: 'ok' }, { ...o, commit: 'main' })).toThrow(/hash/);
  });
});

describe('Worker de punta a punta: /informe y el comando', () => {
  afterEach(() => vi.unstubAllGlobals());
  const KEY = newStateKey();
  const env = {
    TELEGRAM_TOKEN: 'TOK',
    TELEGRAM_CHAT_ID: '42',
    TELEGRAM_WEBHOOK_SECRET: 's',
    STATE_KEY: KEY,
    STATE_BASE_URL: 'https://raw.example/estado',
    GITHUB_REPO: 'o/r',
    GITHUB_DISPATCH_TOKEN: 'gh',
    PROBE_TOKEN: 'p',
  } as unknown as Env;
  type Req = Parameters<typeof worker.fetch>[0];

  it('GET /informe y /informe.css', async () => {
    const inf = informe();
    vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/informes/MSFT.json') ? new Response(JSON.stringify(inf)) : new Response('no', { status: 404 })));
    const page = await worker.fetch(new Request(`https://w/informe?t=MSFT&v=${SHA}`) as unknown as Req, env);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const css = await worker.fetch(new Request('https://w/informe.css') as unknown as Req, env);
    expect(css.headers.get('content-type')).toContain('text/css');
  });

  it('POST /telegram con /informe: lanza el workflow y contesta', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.startsWith('https://api.github.com/')) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
    const req = new Request('https://w/telegram', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({ update_id: 1, message: { chat: { id: 42 }, from: { id: 7 }, text: '/informe KO' } }),
    });
    expect((await worker.fetch(req as unknown as Req, env)).status).toBe(200);
    expect(calls).toEqual(['https://api.github.com/repos/o/r/actions/workflows/informe.yml/dispatches', 'https://api.telegram.org/botTOK/sendMessage']);
  });

  it('sin GITHUB_DISPATCH_TOKEN el comando no hace nada', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (calls.push(url), new Response('{}')));
    const { GITHUB_DISPATCH_TOKEN: _t, ...noToken } = env;
    const req = new Request('https://w/telegram', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({ update_id: 1, message: { chat: { id: 42 }, from: { id: 7 }, text: '/informe KO' } }),
    });
    await worker.fetch(req as unknown as Req, noToken as Env);
    expect(calls).toEqual([]);
  });
});
