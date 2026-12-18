import type { InlineButton, NotifierPort, SendOptions } from '../../ports/notify';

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
  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly fetchFn: typeof fetch = (u, i) => fetch(u, i),
  ) {}

  private async call(method: string, body: Record<string, unknown>): Promise<void> {
    const res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Nunca incluir la URL en el error: contiene el token.
    if (!res.ok) throw new Error(`Telegram ${method} falló: HTTP ${res.status}`);
  }

  /** El texto debe venir ya escapado (`escapeHtml`) donde incluya datos variables: se envía con parse_mode HTML. */
  async send(text: string, opts?: SendOptions): Promise<void> {
    if (text.length > MAX_TEXT) throw new Error(`mensaje de ${text.length} caracteres: excede ${MAX_TEXT} (hay que partirlo antes)`);
    await this.call('sendMessage', {
      chat_id: this.chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(opts?.silent ? { disable_notification: true } : {}),
      ...(opts?.buttons ? { reply_markup: keyboard(opts.buttons) } : {}),
    });
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: callbackId, ...(text ? { text: text.slice(0, 200) } : {}) });
  }

  async clearButtons(chatId: number, messageId: number): Promise<void> {
    await this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }
}
