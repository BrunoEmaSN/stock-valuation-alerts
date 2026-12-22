import { getJson, getText } from './adapters/http';
import { GithubWorkflow } from './adapters/github';
import { TelegramNotifier } from './adapters/notify/telegram';
import { decryptJson } from './adapters/state/crypto';
import { fichasSchema, privateStateSchema } from './adapters/state/schemas';
import { safeEqual, isAuthorized } from './app/auth';
import { handleUpdate } from './app/button';
import { handleCommand } from './app/command';
import { informeCss, serveInforme } from './app/informe-page';
import { runCron } from './app/cron';
import { expireButtons } from './app/expire';
import { ALERTS_CONFIG } from './core/config';
import { ProviderError } from './ports/errors';

export interface Env {
  /** bot de Telegram y chat donde llegan los avisos (`wrangler secret put`) */
  TELEGRAM_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  /** opcional: si está, el botón además exige este usuario */
  TELEGRAM_ALLOWED_USER_ID?: string;
  /** `secret_token` del webhook (encabezado X-Telegram-Bot-Api-Secret-Token) */
  TELEGRAM_WEBHOOK_SECRET: string;
  /** clave de la parte privada del estado (la misma que en GitHub) */
  STATE_KEY: string;
  /** URL base de la rama `estado` en raw.githubusercontent.com (variable pública en wrangler.toml) */
  STATE_BASE_URL: string;
  /** "dueño/repo" de GitHub (variable pública en wrangler.toml): informes y workflow `informe` */
  GITHUB_REPO: string;
  /** token de grano fino con permiso SOLO de Actions en este repo, para lanzar los workflows `informe` y `diario` (opcional) */
  GITHUB_DISPATCH_TOKEN?: string;
  /** Bearer token de los endpoints de diagnóstico */
  PROBE_TOKEN: string;
  /** base D1 (binding en wrangler.toml; sin uso por ahora) */
  DB: D1Database;
}

const loadFichas = async (env: Env) => {
  const r = fichasSchema.safeParse(await getJson('github', `${env.STATE_BASE_URL}/fichas.json`, { timeoutMs: 5000 }));
  if (!r.success) throw new ProviderError('github', 'parse', 'fichas.json con forma inesperada');
  return r.data;
};

/**
 * Worker: no evalúa nada (eso lo hace GitHub Actions). Atiende el webhook de Telegram (botón "Ver detalle", spec §6.6, y
 * comando `/informe`, §6.7), sirve la página del informe (`/informe`, datos públicos) y, con crons, quita los botones
 * vencidos y lanza la corrida diaria en hora (respaldo del cron de GitHub, §12.3). `/health` (con Bearer) confirma que está vivo.
 */
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      if (!(await isAuthorized(request, env.PROBE_TOKEN))) return new Response('Unauthorized', { status: 401 });
      return Response.json({ ok: true });
    }
    if (url.pathname === '/informe' && request.method === 'GET') return serveInforme(url, { repo: env.GITHUB_REPO });
    if (url.pathname === '/informe.css' && request.method === 'GET') return informeCss();
    if (url.pathname === '/telegram' && request.method === 'POST') {
      const secret = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      if (!env.TELEGRAM_WEBHOOK_SECRET || !(await safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET))) return new Response('Unauthorized', { status: 401 });
      let update: unknown;
      try {
        update = await request.json();
      } catch {
        return new Response('ok');
      }
      try {
        const notifier = new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID);
        const button = await handleUpdate(update, {
          now: Date.now(),
          chatId: env.TELEGRAM_CHAT_ID,
          ...(env.TELEGRAM_ALLOWED_USER_ID ? { allowedUserId: env.TELEGRAM_ALLOWED_USER_ID } : {}),
          ttlHours: ALERTS_CONFIG.buttonTtlHours,
          notifier,
          loadFichas: () => loadFichas(env),
        });
        if (button === 'ignored' && env.GITHUB_DISPATCH_TOKEN) {
          await handleCommand(update, {
            chatId: env.TELEGRAM_CHAT_ID,
            ...(env.TELEGRAM_ALLOWED_USER_ID ? { allowedUserId: env.TELEGRAM_ALLOWED_USER_ID } : {}),
            stateKey: env.STATE_KEY,
            notifier,
            workflow: new GithubWorkflow({ repo: env.GITHUB_REPO, token: env.GITHUB_DISPATCH_TOKEN }),
          });
        }
      } catch (e) {
        // Siempre 200: si no, Telegram reintenta y podría mandar el detalle dos veces.
        console.error(`telegram: ${e instanceof Error ? e.message : 'error'}`);
      }
      return new Response('ok');
    }
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx): Promise<void> {
    ctx.waitUntil(
      runCron(event.cron, {
        dispatchDiario: async () => {
          if (!env.GITHUB_DISPATCH_TOKEN) throw new Error('falta GITHUB_DISPATCH_TOKEN');
          await new GithubWorkflow({ repo: env.GITHUB_REPO, token: env.GITHUB_DISPATCH_TOKEN }).dispatchDiario();
          console.log('corrida diaria pedida a GitHub');
        },
        expireButtons: () =>
          expireButtons({
            now: event.scheduledTime,
            chatId: env.TELEGRAM_CHAT_ID,
            ttlHours: ALERTS_CONFIG.buttonTtlHours,
            keepHours: ALERTS_CONFIG.buttonStateKeepHours,
            notifier: new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID),
            loadPrivate: async () => {
              let blob: string;
              try {
                blob = await getText('github', `${env.STATE_BASE_URL}/private.enc`, { timeoutMs: 5000 });
              } catch (e) {
                // todavía no hay estado: no hay botones que quitar
                if (e instanceof ProviderError && e.status === 404) return {};
                throw e;
              }
              return privateStateSchema.parse(await decryptJson(blob, env.STATE_KEY));
            },
          }).then((r) => console.log(`vencimiento de botones: ${r.cleared} de ${r.due} (${r.failed} rechazados)`)),
      })
        .then((job) => {
          if (job === 'desconocido') console.error(`cron sin tarea: ${event.cron}`);
        })
        .catch((e: unknown) => {
          // sin detalles que puedan traer el token
          console.error(`cron ${event.cron}: ${e instanceof ProviderError ? `${e.provider} ${e.kind} ${e.status ?? ''}` : e instanceof Error ? e.message : 'error'}`);
          throw e;
        }),
    );
  },
} satisfies ExportedHandler<Env>;
