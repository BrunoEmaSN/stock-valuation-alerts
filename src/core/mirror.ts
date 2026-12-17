import type { Candle } from './types';

/** Vela espejada (precios negados): permite evaluar el short con la misma lógica que el long. */
export const mirrorCandle = (c: Candle): Candle => ({ t: c.t, o: -c.o, h: -c.l, l: -c.h, c: -c.c, v: c.v });
