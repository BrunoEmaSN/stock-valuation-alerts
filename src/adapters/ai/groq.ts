/**
 * Groq (spec §6.7.3): trayectoria del CEO y del director financiero con búsqueda web (`browser_search`). Las fuentes se
 * toman de lo que devolvió la herramienta (páginas abiertas primero), no del texto del modelo: en la prueba del
 * 2026-12-18 el modelo no escribió las URLs aunque se le pidió. La clave nunca se loguea ni va en un error.
 */
import { z } from 'zod';
import type { LeadershipProfile } from '../../core/insiders';
import type { ProfilePort } from '../../ports/ai';
import { ProviderError } from '../../ports/errors';
import type { FetchFn } from '../http';

export const GROQ_MODEL = 'openai/gpt-oss-120b';
/** tope del texto: más largo = error explícito (no se recorta) */
const MAX_TEXT = 4000;
const MAX_SOURCES = 12;

const toolSchema = z.object({
  type: z.string(),
  search_results: z
    .object({ results: z.array(z.object({ title: z.string().nullable().optional(), url: z.string() })).nullable().optional() })
    .nullable()
    .optional(),
});
const responseSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable(), executed_tools: z.array(toolSchema).nullable().optional() }) }))
    .min(1),
});
type Tool = z.infer<typeof toolSchema>;

export function prompt(company: { ticker: string; name: string }, today: string): string {
  return [
    `Buscá en la web quiénes son hoy (${today}) el CEO y el director financiero (CFO) de ${company.name} (ticker ${company.ticker}).`,
    'Para cada uno: nombre, cargo, desde cuándo lo ocupa, formación y trayectoria (empresas y cargos anteriores).',
    'Respondé en español, en 8 viñetas como máximo, que empiecen con "- ".',
    'Solo hechos que estén en las páginas que leas. No incluyas noticias recientes, opiniones, sueldos ni afirmaciones',
    'del tipo "no hubo escándalos". Si no encontrás algo, omitilo.',
  ].join(' ');
}

/** Saca las marcas de cita del modelo (【1†L10-L12】) y espacios de más. */
export const cleanText = (s: string): string =>
  s
    .replace(/【[^】]*】/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

/** Fuentes de la respuesta de la herramienta: páginas abiertas primero, después los resultados de búsqueda; sin repetir. */
export function sources(tools: readonly Tool[] | null | undefined): { title: string; url: string }[] {
  const opened: { title: string; url: string }[] = [];
  const found: { title: string; url: string }[] = [];
  for (const t of tools ?? []) {
    for (const r of t.search_results?.results ?? []) {
      let u: URL;
      try {
        u = new URL(r.url);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
      // las páginas abiertas traen de título "dominio - viewing lines …": se muestra el dominio
      const title = t.type === 'browser.open' || !r.title ? u.hostname : r.title;
      (t.type === 'browser.open' ? opened : found).push({ title: title.slice(0, 200), url: u.href });
    }
  }
  const seen = new Set<string>();
  return [...opened, ...found].filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true))).slice(0, MAX_SOURCES);
}

export interface GroqOpts {
  apiKey: string;
  model?: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  /**
   * espera mínima entre consultas: cada una usa ~12.000 tokens y el plan gratuito permite 8.000 por minuto (verificado
   * el 2026-12-18: dos seguidas dan 429)
   */
  minIntervalMs?: number;
  /** para los tests */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class GroqProfiler implements ProfilePort {
  readonly name = 'groq';
  private readonly model: string;
  private last: number | undefined;
  constructor(private readonly opts: GroqOpts) {
    if (!opts.apiKey.trim()) throw new ProviderError('groq', 'unsupported', 'falta GROQ_API_KEY');
    this.model = opts.model ?? GROQ_MODEL;
  }

  private sleep(ms: number): Promise<void> {
    return (this.opts.sleep ?? ((x: number) => new Promise((r) => setTimeout(r, x))))(ms);
  }

  private async call(body: string): Promise<Response> {
    const now = this.opts.now ?? Date.now;
    if (this.last !== undefined) {
      const wait = this.last + (this.opts.minIntervalMs ?? 65_000) - now();
      if (wait > 0) await this.sleep(wait);
    }
    this.last = now();
    const fetchFn: FetchFn = this.opts.fetchFn ?? ((u, i) => fetch(u, i));
    try {
      return await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${this.opts.apiKey.trim()}`, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
      });
    } catch {
      throw new ProviderError('groq', 'network', 'sin respuesta de Groq');
    }
  }

  async leadership(company: { ticker: string; name: string }, today: string): Promise<LeadershipProfile> {
    const body = JSON.stringify({
      model: this.model,
      reasoning_effort: 'low',
      max_completion_tokens: 1500,
      tools: [{ type: 'browser_search' }],
      messages: [{ role: 'user', content: prompt(company, today) }],
    });
    let res = await this.call(body);
    if (res.status === 429) {
      // un reintento si el límite es el de por minuto (sin retry-after, se espera un minuto); si pide más, es el diario
      const header = res.headers.get('retry-after');
      const wait = header === null ? 60 : Number(header);
      if (Number.isFinite(wait) && wait > 0 && wait <= 90) {
        await this.sleep(wait * 1000);
        this.last = undefined;
        res = await this.call(body);
      }
    }
    if (res.status === 429) throw new ProviderError('groq', 'rate_limited', 'HTTP 429', 429);
    if (!res.ok) throw new ProviderError('groq', 'http', `HTTP ${res.status}`, res.status);
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new ProviderError('groq', 'parse', 'la respuesta no es JSON', res.status);
    }
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success) throw new ProviderError('groq', 'parse', 'respuesta con forma inesperada');
    const msg = parsed.data.choices[0]?.message;
    const text = cleanText(msg?.content ?? '');
    if (!text) throw new ProviderError('groq', 'parse', 'respuesta vacía');
    if (text.length > MAX_TEXT) throw new ProviderError('groq', 'parse', `respuesta de ${text.length} caracteres (tope ${MAX_TEXT})`);
    const src = sources(msg?.executed_tools);
    // sin fuentes no se muestra: es la condición para usar la IA (spec §6.7.3)
    if (!src.length) throw new ProviderError('groq', 'parse', 'la respuesta no trae fuentes');
    return { generated: today, model: this.model, text, sources: src };
  }
}
