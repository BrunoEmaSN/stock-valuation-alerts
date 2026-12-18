/**
 * GET /informe?t=TICKER&v=COMMIT (spec §6.7): el Worker lee `informes/<TICKER>.json` de la rama `estado` (o del commit
 * `v`, que el workflow pone en el enlace: así no hay versiones viejas en caché) y devuelve la página ya armada. Sin
 * JavaScript; la CSP no deja cargar nada más que la hoja de estilos propia.
 */
import { getJson, type FetchFn } from '../adapters/http';
import { informeSchema } from '../adapters/state/schemas';
import { INFORME_CSS, errorPage, informePage } from '../core/report-page';
import { ProviderError } from '../ports/errors';

const TICKER_FILE_RE = /^[A-Z][A-Z0-9-]{0,9}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const html = (body: string, status: number, cache: string): Response =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cache, ...SECURITY_HEADERS } });

export function informeCss(): Response {
  return new Response(INFORME_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600', ...SECURITY_HEADERS } });
}

export interface InformePageDeps {
  /** "dueño/repo" */
  repo: string;
  fetchFn?: FetchFn;
}

export async function serveInforme(url: URL, d: InformePageDeps): Promise<Response> {
  const t = (url.searchParams.get('t') ?? '').toUpperCase().replace('.', '-');
  const v = url.searchParams.get('v') ?? '';
  if (!TICKER_FILE_RE.test(t)) return html(errorPage('Falta el ticker (por ejemplo, /informe?t=MSFT).'), 400, 'no-store');
  if (v !== '' && !COMMIT_RE.test(v)) return html(errorPage('Enlace inválido.'), 400, 'no-store');
  const ref = v || 'estado';
  let raw: unknown;
  try {
    raw = await getJson('github', `https://raw.githubusercontent.com/${d.repo}/${ref}/informes/${t}.json`, {
      timeoutMs: 5000,
      ...(d.fetchFn ? { fetchFn: d.fetchFn } : {}),
    });
  } catch (e) {
    if (e instanceof ProviderError && e.status === 404) {
      return html(errorPage(`Todavía no hay informe de ${t}. Pedilo en Telegram con /informe ${t}.`), 404, 'no-store');
    }
    return html(errorPage('No pude leer el informe de GitHub. Probá en un rato.'), 502, 'no-store');
  }
  const parsed = informeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.ticker !== t) return html(errorPage(`El informe guardado es de una versión anterior o tiene una forma inesperada. Pedilo de nuevo en Telegram con /informe ${t}.`), 502, 'no-store');
  // con commit el contenido no cambia nunca; sin commit, la rama puede actualizarse
  return html(informePage(parsed.data), 200, v ? 'private, max-age=86400' : 'no-cache');
}
