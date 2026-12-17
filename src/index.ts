import { isAuthorized } from './app/auth';

export interface Env {
  /** bot de Telegram y chat donde llegan los avisos (`wrangler secret put`) */
  TELEGRAM_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  /** Bearer token de los endpoints de diagnóstico */
  PROBE_TOKEN: string;
  /** base D1 (binding en wrangler.toml) */
  DB: D1Database;
}

/**
 * Worker mínimo: el esqueleto sobre el que se construye lo que defina `docs/spec.md`.
 * `/health` (con Bearer) confirma que el Worker está vivo y autenticando; todo lo demás es 404.
 */
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      if (!(await isAuthorized(request, env.PROBE_TOKEN))) return new Response('Unauthorized', { status: 401 });
      return Response.json({ ok: true });
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
