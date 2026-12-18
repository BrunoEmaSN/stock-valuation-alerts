/**
 * Cifrado de la parte privada del estado (spec §5): AES-GCM de 256 bits con la clave del secreto `STATE_KEY` (32 bytes en
 * base64). Formato: `v1:` + base64(iv de 12 bytes ‖ texto cifrado con su etiqueta). WebCrypto: igual en Node y en Workers.
 */
const PREFIX = 'v1:';

const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Genera una clave nueva para `STATE_KEY`. */
export function newStateKey(): string {
  return toB64(crypto.getRandomValues(new Uint8Array(32)));
}

async function importKey(b64: string): Promise<CryptoKey> {
  let raw: Uint8Array;
  try {
    raw = fromB64(b64.trim());
  } catch {
    throw new Error('STATE_KEY no es base64 válido');
  }
  if (raw.length !== 32) throw new Error(`STATE_KEY tiene que tener 32 bytes (tiene ${raw.length})`);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptJson(value: unknown, keyB64: string): Promise<string> {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return PREFIX + toB64(out);
}

/** Error explícito si la clave no corresponde o el contenido fue alterado (nunca se devuelve basura en silencio). */
export async function decryptJson(blob: string, keyB64: string): Promise<unknown> {
  if (!blob.startsWith(PREFIX)) throw new Error('estado privado con formato desconocido');
  const key = await importKey(keyB64);
  const raw = fromB64(blob.slice(PREFIX.length).trim());
  if (raw.length < 13) throw new Error('estado privado truncado');
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  } catch {
    throw new Error('no se pudo descifrar el estado privado (¿cambió STATE_KEY o se alteró el archivo?)');
  }
  return JSON.parse(new TextDecoder().decode(plain)) as unknown;
}
