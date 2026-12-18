/** Estadística mínima del núcleo. Puro. */

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('mediana de una lista vacía');
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? (s[(n - 1) / 2] as number) : ((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2;
}
