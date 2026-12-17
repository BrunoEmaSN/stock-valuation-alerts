import { z } from 'zod';
import { escapeHtml } from '../adapters/notify/telegram';
import type { NotifierPort } from '../ports/notify';
import type { Decision, StatePort } from '../ports/state';
import { safeEqual } from './auth';
import { parseCallbackData } from './alerts';

/** Solo lo que usamos del Update de Telegram; el resto se ignora. Toda entrada externa pasa por acá (zod). */
const User = z.object({ id: z.number() });
const Chat = z.object({ id: z.number(), type: z.string() });
const UpdateSchema = z.object({
  update_id: z.number(),
  message: z.object({ message_id: z.number(), from: User.optional(), chat: Chat, text: z.string().optional() }).optional(),
  callback_query: z
    .object({
      id: z.string(),
      from: User,
      data: z.string().optional(),
      message: z.object({ message_id: z.number(), chat: Chat }).optional(),
    })
    .optional(),
});
export type TelegramUpdate = z.infer<typeof UpdateSchema>;

export function parseUpdate(body: unknown): TelegramUpdate | undefined {
  const r = UpdateSchema.safeParse(body);
  return r.success ? r.data : undefined;
}

/** ¿El pedido viene de Telegram? Telegram reenvía el `secret_token` que registramos en el webhook. Tiempo constante. */
export async function isTelegramRequest(request: Request, secret: string | undefined): Promise<boolean> {
  if (!secret) return false; // sin secreto configurado, nada pasa
  return safeEqual(request.headers.get('x-telegram-bot-api-secret-token') ?? '', secret);
}

/** Solo el usuario permitido, y solo en chat privado. Cualquier otro se ignora en silencio. */
export function isAllowedUpdate(u: TelegramUpdate, allowedUserId: string | undefined): boolean {
  if (!allowedUserId) return false;
  const from = u.callback_query?.from.id ?? u.message?.from?.id;
  const chat = u.callback_query?.message?.chat ?? u.message?.chat;
  return from !== undefined && String(from) === allowedUserId && chat?.type === 'private';
}

const DECISION_TEXT: Record<Decision, string> = { long: 'Entrada long', short: 'Entrada short', none: 'No operás esta señal', closed: 'Posición cerrada' };

const HELP = [
  '<b>Comandos</b>',
  '/estado — pausa y última decisión',
  '/pausa — deja de avisar ENTRADAS nuevas (las salidas de tus posiciones abiertas siguen avisando)',
  '/reanudar — vuelve a avisar entradas',
  '/ayuda — este mensaje',
].join('\n');

export interface HandlerDeps {
  notifier: NotifierPort;
  state: StatePort;
  allowedUserId: string | undefined;
  now: number;
}

/** Procesa un Update ya autenticado a nivel de webhook. Un usuario no permitido no recibe NI respuesta. */
export async function handleUpdate(update: TelegramUpdate, d: HandlerDeps): Promise<void> {
  if (!isAllowedUpdate(update, d.allowedUserId)) return;

  const cb = update.callback_query;
  if (cb) {
    const parsed = cb.data ? parseCallbackData(cb.data) : undefined;
    if (!parsed) return void (await d.notifier.answerCallback(cb.id, 'Botón no reconocido'));
    const { previous, unknown } = await d.state.recordDecision(parsed.signalId, parsed.decision, d.now);
    if (unknown) {
      await d.notifier.answerCallback(cb.id, 'Esa señal ya no existe');
    } else if (previous === parsed.decision) {
      await d.notifier.answerCallback(cb.id, 'Ya estaba registrado');
    } else {
      await d.notifier.answerCallback(cb.id, previous ? `${DECISION_TEXT[parsed.decision]} (antes: ${DECISION_TEXT[previous]})` : DECISION_TEXT[parsed.decision]);
    }
    // Sacar los botones evita doble registro; si falla (mensaje viejo) no es grave.
    if (cb.message) await d.notifier.clearButtons(cb.message.chat.id, cb.message.message_id).catch(() => undefined);
    return;
  }

  const text = update.message?.text?.trim();
  if (!text?.startsWith('/')) return;
  const cmd = (text.split(/\s+/)[0] ?? '').split('@')[0]?.toLowerCase();
  switch (cmd) {
    case '/estado': {
      const s = await d.state.status();
      await d.notifier.send(
        [
          `Avisos: <b>${s.paused ? '⏸ en pausa' : '▶️ activos'}</b>`,
          `Posiciones abiertas: ${s.openPositions} · decisiones registradas: ${s.decisions}`,
          s.lastDailyT ? `Última evaluación diaria completa: vela ${new Date(s.lastDailyT).toISOString().slice(0, 10)}` : 'Todavía no hubo una evaluación diaria completa.',
          s.lastSignalId && s.lastDecision ? `Última: ${DECISION_TEXT[s.lastDecision]} · <code>${escapeHtml(s.lastSignalId)}</code>` : 'Todavía no registraste ninguna.',
        ].join('\n'),
      );
      return;
    }
    case '/pausa':
      await d.state.setPaused(true, d.now);
      await d.notifier.send('⏸ Avisos en pausa. /reanudar para volver.');
      return;
    case '/reanudar':
      await d.state.setPaused(false, d.now);
      await d.notifier.send('▶️ Avisos activos.');
      return;
    case '/start':
    case '/ayuda':
      await d.notifier.send(HELP);
      return;
    default:
      await d.notifier.send(`Comando no reconocido.\n\n${HELP}`);
  }
}

export interface WebhookDeps extends HandlerDeps {
  /** secret_token registrado en setWebhook */
  secret: string | undefined;
}

/**
 * Ruta POST del webhook. 401 si no viene de Telegram. Todo lo demás responde 200: si devolviéramos error,
 * Telegram reintentaría el mismo update una y otra vez. Los fallos internos se loguean sin datos sensibles.
 */
export async function processWebhook(request: Request, d: WebhookDeps): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!(await isTelegramRequest(request, d.secret))) return new Response('Unauthorized', { status: 401 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('ok');
  }
  const update = parseUpdate(body);
  if (!update) return new Response('ok');
  try {
    await handleUpdate(update, d);
  } catch (e) {
    console.error('Error procesando update de Telegram:', e instanceof Error ? e.message : 'desconocido');
    // El usuario ya pasó la autenticación: conviene que sepa que su pedido no se procesó (sin detalles internos).
    if (isAllowedUpdate(update, d.allowedUserId)) await d.notifier.send('⚠️ No pude procesar eso (el estado aún no está disponible).').catch(() => undefined);
  }
  return new Response('ok');
}
