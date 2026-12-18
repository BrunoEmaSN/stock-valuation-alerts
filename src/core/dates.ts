/**
 * Fechas de calendario como texto `AAAA-MM-DD` (UTC). Puro: nunca lee el reloj; toda fecha entra por parámetro.
 * Las comparaciones de texto sirven porque el formato es fijo.
 */

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(d: string): boolean {
  if (!ISO_DATE.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/** ms UTC del inicio del día. Error explícito si la fecha no es válida. */
export function dayMs(d: string): number {
  if (!isIsoDate(d)) throw new Error(`fecha inválida: "${d}" (se espera AAAA-MM-DD)`);
  return Date.parse(`${d}T00:00:00Z`);
}

export const fromMs = (t: number): string => new Date(t).toISOString().slice(0, 10);

export const addDays = (d: string, n: number): string => fromMs(dayMs(d) + n * DAY_MS);

/** Días de `a` a `b` (positivo si `b` es posterior). */
export const daysBetween = (a: string, b: string): number => Math.round((dayMs(b) - dayMs(a)) / DAY_MS);

/**
 * Los `n` últimos fines de mes ESTRICTAMENTE anteriores a `asOf`, ascendentes. El mes de `asOf` nunca entra (su fin de mes
 * es igual o posterior a `asOf`), así que el valor de hoy no se compara contra sí mismo.
 */
export function monthEndsBefore(asOf: string, n: number): string[] {
  const t = dayMs(asOf);
  const y = new Date(t).getUTCFullYear();
  const m = new Date(t).getUTCMonth();
  const out: string[] = [];
  // Date.UTC(y, m - k + 1, 0) = último día del mes (m - k)
  for (let k = n; k >= 1; k--) out.push(fromMs(Date.UTC(y, m - k + 1, 0)));
  return out;
}

const MINUTE_MS = 60_000;

/** Fecha local (AAAA-MM-DD) de un instante, con un huso fijo en minutos respecto de UTC (Argentina: −180). */
export const localDate = (t: number, offsetMinutes: number): string => fromMs(t + offsetMinutes * MINUTE_MS);

/** Minutos desde las 00:00 locales de un instante. */
export function localMinutes(t: number, offsetMinutes: number): number {
  const d = new Date(t + offsetMinutes * MINUTE_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Lunes a viernes (los feriados no se distinguen: esos días los precios no cambian). */
export function isWeekday(d: string): boolean {
  const w = new Date(dayMs(d)).getUTCDay();
  return w !== 0 && w !== 6;
}

/** Día hábil anterior a `d` (el del lunes es el viernes). */
export function previousBusinessDay(d: string): string {
  let x = addDays(d, -1);
  while (!isWeekday(x)) x = addDays(x, -1);
  return x;
}
