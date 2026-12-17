import type { Candle } from '../src/core/types';
import { DAY, HOUR, M15, candlesFromCloses, path } from './series';

/** Escenario alcista sintético: diario en tendencia, horario con confluencia en ~123, 15m cayendo a la zona. */
export const daily = candlesFromCloses(path([[0, 100], [299, 300]], 1), { stepMs: DAY, rangePct: 0.01 });
export const hourly = candlesFromCloses(
  path(
    [[0, 100], [60, 100], [100, 110], [140, 110], [160, 124], [190, 124], [200, 124], [230, 160], [260, 160], [300, 123.6], [330, 123.6]],
    0.4,
  ),
  { stepMs: HOUR, rangePct: 0.004 },
);
export const m15Base = candlesFromCloses(path([[0, 126], [59, 123.7]]), { stepMs: M15, rangePct: 0.002 });
export const hammer: Candle = { t: (m15Base.at(-1) as Candle).t + M15, o: 123.8, h: 124, l: 122.6, c: 123.9, v: 100 };
export const m15: Candle[] = [...m15Base, hammer];
