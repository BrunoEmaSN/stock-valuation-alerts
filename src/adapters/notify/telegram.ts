import type { NotifierPort } from '../../ports/notify';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class TelegramNotifier implements NotifierPort {
  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly fetchFn: typeof fetch = (u, i) => fetch(u, i),
  ) {}

  async send(text: string): Promise<void> {
    const res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.chatId,
        text: text.slice(0, 4000),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    // Nunca incluir la URL en el error: contiene el token.
    if (!res.ok) throw new Error(`Telegram sendMessage falló: HTTP ${res.status}`);
  }
}
