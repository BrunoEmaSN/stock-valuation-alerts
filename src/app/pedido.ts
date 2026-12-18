/**
 * Pedido de informe cifrado (spec §6.7). Los parámetros de un workflow son públicos: el Worker manda el ticker cifrado
 * con `STATE_KEY` y el workflow lo descifra. Se rellena hasta un largo fijo para que el largo del texto cifrado no
 * delate el del ticker; el IV aleatorio hace que dos pedidos del mismo ticker no se puedan relacionar.
 */
import { z } from 'zod';
import { decryptJson, encryptJson } from '../adapters/state/crypto';

/** Mismo formato que la lista de seguimiento; se acepta el punto de las clases (BRK.B). */
export const TICKER_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;

const PAD_TO = 10;
const pedidoSchema = z.object({ t: z.string().regex(TICKER_RE), p: z.string() }).strict();

export async function encodePedido(ticker: string, key: string): Promise<string> {
  const t = ticker.trim().toUpperCase();
  if (!TICKER_RE.test(t)) throw new Error(`ticker inválido: "${t}"`);
  return encryptJson({ t, p: '.'.repeat(PAD_TO - t.length) }, key);
}

/**
 * El parámetro `pedido` del workflow: vacío (solo la lista), cifrado (`v1:…`, desde Telegram) o un ticker a la vista
 * (corrida a mano; queda en los registros públicos).
 */
export async function decodePedido(raw: string | undefined, key: string): Promise<string | undefined> {
  const s = raw?.trim() ?? '';
  if (s === '') return undefined;
  if (s.startsWith('v1:')) {
    const r = pedidoSchema.safeParse(await decryptJson(s, key));
    if (!r.success) throw new Error('pedido cifrado con forma inesperada');
    return r.data.t;
  }
  const t = s.toUpperCase();
  if (!TICKER_RE.test(t)) throw new Error('pedido inválido: ni ticker ni pedido cifrado');
  return t;
}
