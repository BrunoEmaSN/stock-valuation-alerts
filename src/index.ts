import { PROVIDER_NAMES, createProvider } from './adapters/market';
import { TelegramNotifier } from './adapters/notify/telegram';
import { isAuthorized } from './app/auth';
import { processWebhook } from './app/telegram';
import type { StatePort } from './ports/state';
import { fetchTrace, formatProbe, probeProviders, type ProbeResult } from './app/probe';

export interface Env {
  TELEGRAM_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  PROBE_TOKEN: string;
  /** secret_token que se registra en setWebhook (`wrangler secret put`) */
  TELEGRAM_WEBHOOK_SECRET: string;
  /** id numérico de Telegram del único usuario autorizado */
  TELEGRAM_ALLOWED_USER_ID: string;
  DATA_PROVIDERS?: string;
  PROBE_SYMBOL?: string;
}

async function runProbe(
  env: Env,
  now: number,
  trigger: 'cron' | 'http',
  colo?: string,
): Promise<ProbeResult[]> {
  // El probe prueba TODOS los proveedores, independientemente de DATA_PROVIDERS.
  const providers = PROVIDER_NAMES.map((n) => createProvider(n));
  const symbol = env.PROBE_SYMBOL ?? 'BTC-USDT-PERP';
  const [results, trace] = await Promise.all([probeProviders(providers, symbol, now), fetchTrace()]);
  const text = formatProbe(results, { trigger, now, colo: colo ?? trace.colo, loc: trace.loc });
  try {
    await new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID).send(text);
  } catch (e) {
    console.error('No se pudo enviar el probe por Telegram:', e instanceof Error ? e.message : e);
  }
  return results;
}

/** Hasta la fase 6 (D1) no hay dónde guardar estado: los comandos que lo necesitan avisan en vez de inventar datos. */
const pendingState: StatePort = {
  isPaused: async () => { throw new Error('state_pending'); },
  setPaused: async () => { throw new Error('state_pending'); },
  recordDecision: async () => { throw new Error('state_pending'); },
  status: async () => { throw new Error('state_pending'); },
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/probe') {
      if (!(await isAuthorized(request, env.PROBE_TOKEN))) {
        return new Response('Unauthorized', { status: 401 });
      }
      const colo = (request.cf as { colo?: string } | undefined)?.colo;
      const results = await runProbe(env, Date.now(), 'http', colo);
      return Response.json(results);
    }
    if (url.pathname === '/telegram') {
      return processWebhook(request, {
        secret: env.TELEGRAM_WEBHOOK_SECRET,
        allowedUserId: env.TELEGRAM_ALLOWED_USER_ID,
        notifier: new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID),
        state: pendingState,
        now: Date.now(),
      });
    }
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx): Promise<void> {
    ctx.waitUntil(runProbe(env, event.scheduledTime, 'cron'));
  },
} satisfies ExportedHandler<Env>;
