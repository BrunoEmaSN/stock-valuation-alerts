/** Mensaje de Telegram con el resultado de un pedido de informe (spec §6.7). */
import { z } from 'zod';
import { TICKER_RE } from './pedido';

export type PedidoResult = { ticker: string; status: 'ok' | 'no_facts' | 'unknown' };

const resultSchema = z.object({ ticker: z.string().regex(TICKER_RE), status: z.enum(['ok', 'no_facts', 'unknown']) }).strict();

export function avisoPedido(raw: unknown, o: { workerUrl: string; commit: string }): string {
  const r = resultSchema.parse(raw);
  const base = o.workerUrl.trim().replace(/\/+$/, '');
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(base)) throw new Error('WORKER_URL tiene que ser https://dominio (sin ruta)');
  if (!/^[0-9a-f]{40}$/.test(o.commit.trim())) throw new Error('COMMIT tiene que ser un hash de 40 caracteres');
  // el ticker ya pasó TICKER_RE (solo A-Z, 0-9, punto y guion): no hace falta escaparlo
  switch (r.status) {
    case 'unknown':
      return `La SEC no conoce el ticker <b>${r.ticker}</b>. Revisá cómo se escribe (las clases van con guion: BRK-B).`;
    case 'no_facts':
      return `No pude bajar los balances de <b>${r.ticker}</b> de la SEC (¿un ETF o un emisor sin XBRL?). Probá más tarde.`;
    case 'ok':
      return `📊 Informe de <b>${r.ticker}</b> listo: <a href="${base}/informe?t=${encodeURIComponent(r.ticker)}&amp;v=${o.commit.trim()}">abrir</a>`;
  }
}
