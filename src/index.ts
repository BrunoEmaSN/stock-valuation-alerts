import { PROVIDER_NAMES, createProvider } from './adapters/market';
import { TelegramNotifier } from './adapters/notify/telegram';
import { isAuthorized } from './app/auth';
import { processWebhook } from './app/telegram';
import { D1State } from './adapters/state/d1';
import { runDaily } from './app/daily';
import { DEFAULT_CONFIG } from './core/config';
import { fetchTrace, formatProbe, probeProviders, type ProbeResult } from './app/probe';
import { D1ValuationStore } from './adapters/state/valuation';
import { fetchQuote, fetchTenYearYield } from './adapters/quotes/yahoo';
import { handleSnapshotUpload, runValuation, type ValuationDeps } from './app/valuation';
import { DEFAULT_VALUATION } from './core/config';

export interface Env {
  TELEGRAM_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  PROBE_TOKEN: string;
  /** secret_token que se registra en setWebhook (`wrangler secret put`) */
  TELEGRAM_WEBHOOK_SECRET: string;
  /** id numérico de Telegram del único usuario autorizado */
  TELEGRAM_ALLOWED_USER_ID: string;
  /** base D1 (binding en wrangler.toml) */
  DB: D1Database;
  /** símbolos de tendencia separados por coma */
  TREND_SYMBOLS?: string;
  /** riesgo por operación (USDT) con el que se dimensiona el ejemplo del aviso */
  TREND_RISK_USDT?: string;
  DATA_PROVIDERS?: string;
  PROBE_SYMBOL?: string;
  /** token con el que GitHub Actions sube las fichas de valuación (`wrangler secret put VALUATION_TOKEN`) */
  VALUATION_TOKEN?: string;
}

/** Dependencias de la valuación de acciones (precios de Yahoo; fichas y categorías en D1). */
function valuationDeps(env: Env, now: number, lastAttempt: boolean, forceSummary = false): ValuationDeps {
  return {
    store: new D1ValuationStore(env.DB),
    notifier: new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID),
    quotes: { price: async (t) => (await fetchQuote(t, '5d')).price, tenYear: () => fetchTenYearYield() },
    cfg: DEFAULT_VALUATION,
    now,
    lastAttempt,
    forceSummary,
  };
}

/** Lee los parámetros de la evaluación diaria desde las variables del Worker (con valores por defecto seguros). */
function dailyDeps(env: Env, now: number, lastAttempt: boolean) {
  const symbols = (env.TREND_SYMBOLS ?? 'BTC-USDT-PERP,ETH-USDT-PERP,SOL-USDT-PERP,XRP-USDT-PERP,DOGE-USDT-PERP,BNB-USDT-PERP')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const risk = Number(env.TREND_RISK_USDT ?? '100');
  return {
    provider: createProvider((env.DATA_PROVIDERS ?? 'bybit').split(',')[0]?.trim() || 'bybit'),
    notifier: new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID),
    state: new D1State(env.DB),
    symbols,
    cfg: DEFAULT_CONFIG,
    riskAmount: Number.isFinite(risk) && risk > 0 ? risk : 100,
    now,
    lastAttempt,
  };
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
    if (url.pathname === '/run') {
      // Dispara la evaluación diaria a mano (misma lógica que el cron; idempotente). Mismo token que /probe.
      if (!(await isAuthorized(request, env.PROBE_TOKEN))) return new Response('Unauthorized', { status: 401 });
      return Response.json(await runDaily(dailyDeps(env, Date.now(), false)));
    }
    if (url.pathname === '/valuation/snapshots') {
      return handleSnapshotUpload(request, { token: env.VALUATION_TOKEN, store: new D1ValuationStore(env.DB), now: Date.now() });
    }
    if (url.pathname === '/valuation') {
      // Evalúa ahora y manda el resumen completo por Telegram (para probar). Mismo token que /probe.
      if (!(await isAuthorized(request, env.PROBE_TOKEN))) return new Response('Unauthorized', { status: 401 });
      return Response.json(await runValuation(valuationDeps(env, Date.now(), true, true)));
    }
    if (url.pathname === '/telegram') {
      return processWebhook(request, {
        secret: env.TELEGRAM_WEBHOOK_SECRET,
        allowedUserId: env.TELEGRAM_ALLOWED_USER_ID,
        notifier: new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID),
        state: new D1State(env.DB),
        now: Date.now(),
      });
    }
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx): Promise<void> {
    // Cron diario a las 00:05, 00:35 y 01:05 UTC. El último intento (hora 1) avisa si algo sigue fallando.
    const lastAttempt = new Date(event.scheduledTime).getUTCHours() >= 1;
    ctx.waitUntil(
      runDaily(dailyDeps(env, event.scheduledTime, lastAttempt)).then(
        (r) => console.log(JSON.stringify({ daily: { ...r, problems: r.problems.length } })),
        (e) => console.error('Falló la evaluación diaria:', e instanceof Error ? e.message : 'desconocido'),
      ),
    );
    // Valuación de acciones: mismo cron (00:05 UTC = después del cierre de Wall Street), independiente de la tendencia.
    ctx.waitUntil(
      runValuation(valuationDeps(env, event.scheduledTime, lastAttempt)).then(
        (r) => console.log(JSON.stringify({ valuation: { ...r, evaluations: r.evaluations.length } })),
        (e) => console.error('Falló la valuación de acciones:', e instanceof Error ? e.message : 'desconocido'),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
