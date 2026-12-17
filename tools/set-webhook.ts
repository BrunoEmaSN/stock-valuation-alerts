/**
 * Registra (o consulta) el webhook de Telegram. Necesita red y el token real: NO se puede probar sin ellos.
 *
 *   TELEGRAM_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... npm run webhook -- https://<tu-worker>.workers.dev/telegram
 *   TELEGRAM_TOKEN=... npm run webhook -- --info
 *
 * El secreto es el mismo que se carga con `wrangler secret put TELEGRAM_WEBHOOK_SECRET`
 * (1-256 caracteres: letras, números, _ y -). No se imprime el token.
 */
export {};

const token = process.env.TELEGRAM_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const arg = process.argv[2];

async function call(method: string, body?: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`); // sin URL: contiene el token
  return res.json();
}

try {
  if (!token) throw new Error('Falta TELEGRAM_TOKEN');
  if (arg === '--info') {
    console.log(JSON.stringify(await call('getWebhookInfo'), null, 2));
  } else {
    if (!arg?.startsWith('https://')) throw new Error('Pasá la URL https del Worker, terminada en /telegram');
    if (!secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) throw new Error('TELEGRAM_WEBHOOK_SECRET: 16-256 caracteres [A-Za-z0-9_-]');
    console.log(JSON.stringify(await call('setWebhook', { url: arg, secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true }), null, 2));
  }
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
