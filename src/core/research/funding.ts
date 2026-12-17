import type { Candle, Side } from '../types';

export interface FundingEvent {
  /** instante del cobro (ms UTC) */
  t: number;
  /** tasa del período: positiva = los long pagan a los short */
  rate: number;
}

export interface FundingInput {
  side: Side;
  /** instante de entrada (ms): un evento exactamente en este instante NO se cobra (la posición se abre después) */
  entryT: number;
  /** instante de salida (ms): un evento exactamente en este instante SÍ se cobra */
  exitT: number;
  /** 1R en precio */
  r: number;
  events: readonly FundingEvent[];
  /** precio de referencia en el momento de cada cobro */
  priceAt: (t: number) => number;
}

/**
 * Costo de funding de una operación EN R (positivo = pagó, negativo = cobró).
 * Cada evento en (entryT, exitT] cuesta `lado × tasa × precio / R`, con lado = +1 en long y −1 en short: el long paga
 * cuando la tasa es positiva y el short cobra. Es el mismo cálculo para los dos lados con el signo del lado
 * (una posición de `size = riesgo / R` unidades paga `tasa × size × precio` por evento, es decir `tasa × precio / R` veces el riesgo).
 */
export function fundingCostR(i: FundingInput): number {
  const sign = i.side === 'long' ? 1 : -1;
  let cost = 0;
  for (const e of i.events) {
    if (e.t <= i.entryT || e.t > i.exitT) continue;
    cost += (sign * e.rate * i.priceAt(e.t)) / i.r;
  }
  return cost;
}

/**
 * ¿El historial de funding cubre la operación? Exige eventos cerca de la entrada y de la salida y que no haya huecos
 * mayores a `maxGapMs` (por defecto 9 h: un contrato de 8 h más margen) dentro de la ventana. Sirve para no
 * confundir "no pagó funding" con "no tenemos el dato".
 */
export function fundingCovers(events: readonly FundingEvent[], entryT: number, exitT: number, maxGapMs = 9 * 3_600_000): boolean {
  if (events.length === 0) return false;
  let prev = Number.NEGATIVE_INFINITY;
  let seenBefore = false;
  const inWin: number[] = [];
  for (const e of events) {
    if (e.t <= entryT) {
      prev = e.t;
      seenBefore = true;
    } else if (e.t <= exitT) inWin.push(e.t);
  }
  const first = events[0]!.t;
  if (first > entryT + maxGapMs) return false; // el historial empieza demasiado tarde
  let cursor = seenBefore ? prev : first;
  for (const t of inWin) {
    if (t - cursor > maxGapMs) return false;
    cursor = t;
  }
  return exitT - cursor <= maxGapMs; // también cubre un historial que termina demasiado pronto
}

/**
 * Precio de referencia de un instante = cierre de la vela diaria que lo contiene (la última con apertura <= t).
 * Antes de la primera vela usa la primera; después de la última, la última. Es una aproximación declarada en el protocolo.
 */
export function closeAt(candles: readonly Candle[]): (t: number) => number {
  return (t) => {
    if (candles.length === 0) return Number.NaN;
    let lo = 0;
    let hi = candles.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((candles[mid] as Candle).t <= t) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return (candles[best] as Candle).c;
  };
}
