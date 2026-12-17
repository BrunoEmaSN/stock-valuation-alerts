import type { Candle } from '../src/core/types';
import { daily, hammer, hourly, m15, m15Base } from './scenario';
import { DAY, HOUR, M15, candlesFromCloses, path } from './series';

/** Desplaza una serie para que su última vela abra en `lastT`. */
const retime = (cs: readonly Candle[], lastT: number): Candle[] => {
  const d = lastT - (cs[cs.length - 1] as Candle).t;
  return cs.map((c) => ({ ...c, t: c.t + d }));
};

/** Inicio de la serie 15m: todo lo demás se alinea contra este instante. */
export const X = (m15[0] as Candle).t;
export const d1 = retime(daily, X - DAY); // la última diaria cierra justo en X
export const h1 = retime(hourly, X - HOUR); // la última horaria cierra justo en X

/** Velas 15m que siguen al martillo, a partir de un camino de cierres. */
export const futureFrom = (points: Array<[number, number]>): Candle[] =>
  candlesFromCloses(path(points), { stepMs: M15, rangePct: 0.002 }).map((c, i) => ({
    ...c,
    t: hammer.t + (i + 1) * M15,
  }));

/** Sube hasta superar el objetivo 2 y después cae (cruza la EMA20 hacia abajo). */
export const rallyThenFade = (): Candle[] => futureFrom([[0, 124], [30, 166], [60, 200], [100, 150], [140, 110]]);
/** Se queda lateral cerca de la entrada: no toca stop ni objetivo. */
export const sideways = (): Candle[] => futureFrom([[0, 124], [150, 124.4]]);

export const base15 = m15; // incluye el martillo como última vela
export { m15Base, hammer };

export const WEEK = 7 * DAY;
/** La misma tendencia que la diaria, pero con velas semanales; la última cierra justo en X. */
export const w1 = retime(candlesFromCloses(path([[0, 100], [299, 300]], 1), { stepMs: WEEK, rangePct: 0.01 }), X - WEEK);
