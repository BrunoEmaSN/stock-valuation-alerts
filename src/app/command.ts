/**
 * Comando `/informe TICKER` en Telegram (spec §6.7), atendido por el Worker: cifra el ticker y lanza el workflow
 * `informe`, que contesta con el enlace cuando termina. Solo responde al chat configurado (y al usuario permitido).
 */
import { z } from 'zod';
import type { NotifierPort } from '../ports/notify';
import type { WorkflowPort } from '../ports/workflow';
import { encodePedido, TICKER_RE } from './pedido';

const messageSchema = z.object({
  update_id: z.number(),
  message: z
    .object({
      chat: z.object({ id: z.number() }),
      from: z.object({ id: z.number() }).optional(),
      text: z.string().optional(),
    })
    .optional(),
});

export interface CommandDeps {
  chatId: string;
  allowedUserId?: string;
  stateKey: string;
  notifier: NotifierPort;
  workflow: WorkflowPort;
}

export type CommandOutcome = 'ignored' | 'help' | 'invalid' | 'requested' | 'dispatch_failed';

const HELP =
  'Comandos:\n/informe TICKER — informe con el valor intrínseco y las tablas de 10 años (por ejemplo, <code>/informe MSFT</code>). ' +
  'Sirve para cualquier acción de la SEC, esté o no en tu lista. Tarda 1-2 minutos.';

export async function handleCommand(raw: unknown, d: CommandDeps): Promise<CommandOutcome> {
  const parsed = messageSchema.safeParse(raw);
  const msg = parsed.success ? parsed.data.message : undefined;
  if (!msg?.text) return 'ignored';
  // De otro chat o de otro usuario: ni siquiera se contesta (no se confirma que el bot existe).
  if (String(msg.chat.id) !== d.chatId) return 'ignored';
  if (d.allowedUserId && String(msg.from?.id ?? '') !== d.allowedUserId) return 'ignored';

  // "/informe MSFT" o "/informe@nombre_bot MSFT"
  const m = /^\/informe(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(msg.text.trim());
  if (!m) {
    if (msg.text.trim().startsWith('/')) {
      await d.notifier.send(HELP);
      return 'help';
    }
    return 'ignored';
  }
  const ticker = (m[1] ?? '').toUpperCase().replace('.', '-');
  if (!TICKER_RE.test(ticker)) {
    await d.notifier.send(`Falta el ticker o no es válido. ${HELP}`);
    return 'invalid';
  }
  try {
    await d.workflow.dispatchInforme(await encodePedido(ticker, d.stateKey));
  } catch {
    await d.notifier.send('No pude pedir el informe a GitHub. Probá en un rato (o con "Run workflow" en GitHub).');
    return 'dispatch_failed';
  }
  await d.notifier.send(`Pedí el informe de <b>${ticker}</b>: llega en 1-2 minutos.`);
  return 'requested';
}
