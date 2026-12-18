/**
 * Registra el webhook de Telegram (spec §6.6 y §6.7): botones (`callback_query`) y comandos (`message`, para /informe),
 * con `secret_token`.
 * Uso: WORKER_URL=https://stock-valuation-alerts.<cuenta>.workers.dev npm run set-webhook
 * Lee TELEGRAM_TOKEN y TELEGRAM_WEBHOOK_SECRET de .dev.vars (los mismos que los secretos del Worker). No imprime secretos.
 */
function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`falta la variable ${name}`);
  return v.trim();
}

async function main(): Promise<void> {
  const token = required('TELEGRAM_TOKEN');
  const secret = required('TELEGRAM_WEBHOOK_SECRET');
  // Telegram: 1-256 caracteres, solo A-Z, a-z, 0-9, _ y -
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) throw new Error('TELEGRAM_WEBHOOK_SECRET: solo letras, números, _ y - (1 a 256)');
  const base = required('WORKER_URL').replace(/\/+$/, '');
  if (!base.startsWith('https://')) throw new Error('WORKER_URL tiene que empezar con https://');
  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: `${base}/telegram`, secret_token: secret, allowed_updates: ['callback_query', 'message'], drop_pending_updates: true }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  if (!res.ok || !body.ok) throw new Error(`setWebhook falló: HTTP ${res.status} ${body.description ?? ''}`);
  console.log(`Webhook registrado en ${base}/telegram`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'error desconocido');
  process.exit(1);
});
