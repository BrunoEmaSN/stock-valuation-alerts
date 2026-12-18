/**
 * Parámetros del núcleo. Cada número que se agregue acá es una HIPÓTESIS (convención o valor a validar), nunca un número
 * mágico dentro de la lógica. Cada resultado guarda la versión de los parámetros con los que se calculó.
 */

/** Huella determinística (FNV-1a 32 bits) de un objeto de configuración, con prefijo de versión (p. ej. `v1-1a2b3c4d`). */
export function configVersion(prefix: string, cfg: unknown): string {
  const s = JSON.stringify(cfg);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${prefix}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}
