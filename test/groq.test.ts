import { describe, expect, it } from 'vitest';
import { GroqProfiler, cleanText, prompt, sources } from '../src/adapters/ai/groq';
import { ProviderError } from '../src/ports/errors';

const answer = (over: Record<string, unknown> = {}) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: '- Ana Pérez es CEO desde 2020【1†L10-L12】.  \n- Antes fue CFO de Otra Corp【0†L3-L4】【1†L5】.',
        executed_tools: [
          {
            type: 'browser_search',
            search_results: {
              results: [
                { title: 'Ana Pérez - Empresa', url: 'https://empresa.example/ana' },
                { title: 'Ana Pérez', url: 'https://en.wikipedia.org/wiki/Ana' },
                { title: 'Raro', url: 'javascript:alert(1)' },
                { title: 'Roto', url: 'no es url' },
              ],
            },
          },
          { type: 'browser.open', search_results: { results: [{ title: 'en.wikipedia.org - viewing lines [0 - 576] of 576', url: 'https://en.wikipedia.org/wiki/Ana' }] } },
        ],
        ...over,
      },
    },
  ],
});

function client(responses: Response[], over: Partial<ConstructorParameters<typeof GroqProfiler>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const g = new GroqProfiler({
    apiKey: ' SECRETA ',
    fetchFn: async (url, init) => {
      calls.push({ url, init: init ?? {} });
      const r = responses.shift();
      if (!r) throw new Error('sin más respuestas');
      return r;
    },
    sleep: async (ms) => void sleeps.push(ms),
    ...over,
  });
  return { g, calls, sleeps };
}
const json = (x: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(x), { status, headers });
const CO = { ticker: 'TEST', name: 'Empresa de Prueba' };

describe('trayectoria con Groq (§6.7.3)', () => {
  it('pide con búsqueda web y devuelve texto limpio y las fuentes de la herramienta (abiertas primero, sin repetir)', async () => {
    const { g, calls } = client([json(answer())]);
    const p = await g.leadership(CO, '2026-12-18');
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer SECRETA');
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ model: 'openai/gpt-oss-120b', tools: [{ type: 'browser_search' }], reasoning_effort: 'low' });
    expect(body.messages[0].content).toBe(prompt(CO, '2026-12-18'));
    expect(p).toEqual({
      generated: '2026-12-18',
      model: 'openai/gpt-oss-120b',
      text: '- Ana Pérez es CEO desde 2020.\n- Antes fue CFO de Otra Corp.',
      sources: [
        { title: 'en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/Ana' },
        { title: 'Ana Pérez - Empresa', url: 'https://empresa.example/ana' },
      ],
    });
  });

  it('la consulta pide trayectoria y prohíbe noticias y afirmaciones negativas', () => {
    const p = prompt(CO, '2026-12-18');
    expect(p).toContain('CEO y el director financiero');
    expect(p).toContain('No incluyas noticias recientes');
    expect(p).toContain('"no hubo escándalos"');
  });

  it('sin fuentes, vacía o demasiado larga: error explícito (no se muestra ni se recorta)', async () => {
    await expect(client([json(answer({ executed_tools: [] }))]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/no trae fuentes/);
    await expect(client([json(answer({ executed_tools: null }))]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/no trae fuentes/);
    await expect(client([json(answer({ content: '【1†L1】 ' }))]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/vacía/);
    await expect(client([json(answer({ content: 'x'.repeat(4001) }))]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/tope 4000/);
    await expect(client([json({ choices: [] })]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/forma inesperada/);
    await expect(client([new Response('no json')]).g.leadership(CO, '2026-12-18')).rejects.toThrow(/no es JSON/);
  });

  it('429 con espera corta: espera y reintenta una vez; larga o repetida: rate_limited', async () => {
    const a = client([json({}, 429, { 'retry-after': '7' }), json(answer())]);
    await a.g.leadership(CO, '2026-12-18');
    expect(a.sleeps).toEqual([7000]);
    const b = client([json({}, 429, { 'retry-after': '600' })]);
    await expect(b.g.leadership(CO, '2026-12-18')).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(b.sleeps).toEqual([]);
    const c = client([json({}, 429, { 'retry-after': '1' }), json({}, 429)]);
    await expect(c.g.leadership(CO, '2026-12-18')).rejects.toMatchObject({ kind: 'rate_limited' });
    // sin retry-after: un minuto
    const d = client([json({}, 429), json(answer())]);
    await d.g.leadership(CO, '2026-12-18');
    expect(d.sleeps).toEqual([60_000]);
  });

  it('entre consultas espera lo que falte para el minuto (8.000 tokens por minuto)', async () => {
    let t = 1_000_000;
    const { g, sleeps } = client([json(answer()), json(answer())], { now: () => t });
    await g.leadership(CO, '2026-12-18');
    t += 20_000;
    await g.leadership(CO, '2026-12-18');
    expect(sleeps).toEqual([45_000]);
  });

  it('otros errores: clasificados y sin la clave', async () => {
    const e = await client([json({ error: 'SECRETA' }, 401)]).g.leadership(CO, '2026-12-18').catch((x: Error) => x);
    expect(e).toMatchObject({ kind: 'http', status: 401 });
    expect(String(e)).not.toContain('SECRETA');
    const down = new GroqProfiler({ apiKey: 'k', fetchFn: async () => Promise.reject(new Error('ECONNRESET')) });
    await expect(down.leadership(CO, '2026-12-18')).rejects.toMatchObject({ kind: 'network' });
    expect(() => new GroqProfiler({ apiKey: ' ' })).toThrow(ProviderError);
  });

  it('limpieza del texto y de las fuentes', () => {
    expect(cleanText('a【0†x】 b  c \n d')).toBe('a b c\n d');
    expect(sources(undefined)).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => ({ title: `t${i}`, url: `https://x.example/${i}` }));
    expect(sources([{ type: 'browser_search', search_results: { results: many } }])).toHaveLength(12);
  });
});
