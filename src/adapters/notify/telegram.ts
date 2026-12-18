import { z } from 'zod';
import type { InlineButton, NotifierPort, SendOptions } from '../../ports/notify';

const sentSchema = z.object({ ok: z.literal(true), result: z.object({ message_id: z.number().int() }) });

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Límite de Telegram para el texto de un mensaje. Más largo = error explícito (nunca recortar en silencio). */
export const MAX_TEXT = 4096;
const MAX_CALLBACK_BYTES = 64;

function keyboard(rows: readonly (readonly InlineButton[])[]) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((b) => {
        if (new TextEncoder().encode(b.data).length > MAX_CALLBACK_BYTES) throw new Error(`callback_data excede ${MAX_CALLBACK_BYTES} bytes`);
        return { text: b.text, callback_data: b.data };
      }),
    ),
  };
}

export class TelegramNotifier implements NotifierPort {
  private readonly token: string;
  private readonly chatId: string;

  /** Token y chat sin espacios ni saltos de línea en los bordes (un secreto mal pegado no rompe el envío). */
  constructor(
    token: string,
    chatId: string,
    private readonly fetchFn: typeof fetch = (u, i) => fetch(u, i),
  ) {
    this.token = token.trim();
    this.chatId = chatId.trim();
  }

  private async call(method: string, body: Record<string, unknown>): Promise<Response> {
    const res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Nunca incluir la URL en el error: contiene el token.
    if (!res.ok) throw new Error(`Telegram ${method} falló: HTTP ${res.status}`);
    return res;
  }

  /** El texto debe venir ya escapado (`escapeHtml`) donde incluya datos variables: se envía con parse_mode HTML. */
  async send(text: string, opts?: SendOptions): Promise<{ messageId: number }> {
    if (text.length > MAX_TEXT) throw new Error(`mensaje de ${text.length} caracteres: excede ${MAX_TEXT} (hay que partirlo antes)`);
    const res = await this.call('sendMessage', {
      chat_id: this.chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(opts?.silent ? { disable_notification: true } : {}),
      ...(opts?.buttons ? { reply_markup: keyboard(opts.buttons) } : {}),
    });
    const parsed = sentSchema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new Error('Telegram sendMessage: respuesta inesperada (sin message_id)');
    return { messageId: parsed.data.result.message_id };
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: callbackId, ...(text ? { text: text.slice(0, 200) } : {}) });
  }

  async clearButtons(chatId: number, messageId: number): Promise<void> {
    await this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }
}
