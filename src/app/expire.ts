/**
 * Cron del Worker (spec §6.6): quita los botones de los mensajes con las horas de vencimiento cumplidas. Lee los
 * `message_id` de la parte privada del estado (cifrada). No puede escribir el estado: un mensaje ya limpio se vuelve a
 * intentar en la hora siguiente y Telegram lo rechaza ("no modificado"); por eso un error por mensaje no corta el resto.
 */
import type { PrivateState } from '../core/alerts/decide';
import type { NotifierPort } from '../ports/notify';

export interface ExpireDeps {
  now: number;
  chatId: string;
  ttlHours: number;
  /** horas tras las que ya no se intenta (el workflow los olvida a las mismas horas) */
  keepHours: number;
  notifier: NotifierPort;
  loadPrivate: () => Promise<PrivateState>;
}

export async function expireButtons(d: ExpireDeps): Promise<{ due: number; cleared: number; failed: number }> {
  const priv = await d.loadPrivate();
  const chat = Number(d.chatId);
  if (!Number.isSafeInteger(chat)) throw new Error('TELEGRAM_CHAT_ID no es un número');
  const due = (priv.buttonMessages ?? []).filter((b) => {
    const age = d.now - b.sentAt;
    return age >= d.ttlHours * 3_600_000 && age < d.keepHours * 3_600_000;
  });
  let cleared = 0;
  let failed = 0;
  for (const b of due) {
    try {
      await d.notifier.clearButtons(chat, b.messageId);
      cleared++;
    } catch {
      failed++;
    }
  }
  return { due: due.length, cleared, failed };
}
