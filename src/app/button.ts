/**
 * Botón "Ver detalle" (spec §6.6), atendido por el Worker. Solo responde al chat configurado (y, si está configurado, al
 * usuario permitido). Pasadas las horas de vencimiento desde el ENVÍO del mensaje (la fecha la manda Telegram en el
 * toque), no muestra el detalle: avisa que venció y quita los botones.
 */
import { z } from 'zod';
import { detailText } from '../core/alerts/format';
import type { Fichas } from '../adapters/state/schemas';
import type { NotifierPort } from '../ports/notify';

const updateSchema = z.object({
  update_id: z.number(),
  callback_query: z
    .object({
      id: z.string(),
      from: z.object({ id: z.number() }),
      data: z.string().optional(),
      // Message o InaccessibleMessage (date = 0: mensaje borrado o inaccesible)
      message: z.object({ message_id: z.number(), date: z.number(), chat: z.object({ id: z.number() }) }).optional(),
    })
    .optional(),
});

export interface ButtonDeps {
  now: number;
  chatId: string;
  /** opcional: si está, además del chat se exige este usuario */
  allowedUserId?: string;
  ttlHours: number;
  notifier: NotifierPort;
  /** fichas de la última corrida (rama `estado`); error clasificado si no se pueden leer */
  loadFichas: () => Promise<Fichas>;
}

export type ButtonOutcome = 'ignored' | 'expired' | 'detail' | 'unknown_ticker' | 'unavailable';

export async function handleUpdate(raw: unknown, d: ButtonDeps): Promise<ButtonOutcome> {
  const parsed = updateSchema.safeParse(raw);
  const cq = parsed.success ? parsed.data.callback_query : undefined;
  if (!cq?.message) return 'ignored';
  // De otro chat o de otro usuario: ni siquiera se contesta (no se confirma que el bot existe).
  if (String(cq.message.chat.id) !== d.chatId) return 'ignored';
  if (d.allowedUserId && String(cq.from.id) !== d.allowedUserId) return 'ignored';
  const m = /^detalle:([A-Z0-9.\-]{1,10})$/.exec(cq.data ?? '');
  if (!m) {
    await d.notifier.answerCallback(cq.id);
    return 'ignored';
  }

  // un mensaje inaccesible trae date = 0: siempre queda vencido
  const sentMs = cq.message.date * 1000;
  if (d.now - sentMs >= d.ttlHours * 3_600_000) {
    await d.notifier.answerCallback(cq.id, `Venció (pasaron más de ${d.ttlHours} h)`);
    await d.notifier.clearButtons(cq.message.chat.id, cq.message.message_id);
    return 'expired';
  }

  const ticker = m[1] as string;
  let fichas: Fichas;
  try {
    fichas = await d.loadFichas();
  } catch {
    await d.notifier.answerCallback(cq.id, 'No pude leer los números de la última corrida. Probá en un rato.');
    return 'unavailable';
  }
  const ficha = fichas.stocks[ticker];
  if (!ficha) {
    await d.notifier.answerCallback(cq.id, `${ticker} ya no está en la lista.`);
    return 'unknown_ticker';
  }
  await d.notifier.answerCallback(cq.id);
  await d.notifier.send(detailText(ficha.entry, ficha.evaluation));
  return 'detail';
}
