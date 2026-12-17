import { describe, expect, it } from 'vitest';
import { normalizeCandles, onlyClosed } from '../src/core/candles';
import { NOW, canonical, closedCanonical } from './helpers';

describe('normalizeCandles', () => {
  it('ordena ascendente, deduplica y descarta NaN', () => {
    const messy = [canonical[2]!, canonical[0]!, canonical[0]!, { ...canonical[1]!, c: Number.NaN }];
    expect(normalizeCandles(messy)).toEqual([canonical[0], canonical[2]]);
  });
});

describe('onlyClosed', () => {
  it('descarta la vela en curso', () => {
    expect(onlyClosed(canonical, '15m', NOW)).toEqual(closedCanonical);
  });
  it('una vela cierra exactamente en t + duración', () => {
    const last = canonical[3]!;
    expect(onlyClosed([last], '15m', last.t + 900_000)).toEqual([last]);
    expect(onlyClosed([last], '15m', last.t + 899_999)).toEqual([]);
  });
});

import { closedCount, findGaps } from '../src/core/candles';

describe('closedCount', () => {
  it('cuenta las velas cerradas a una hora dada (sin mirar el futuro)', () => {
    const [a, b, c, d] = canonical as [typeof canonical[0], typeof canonical[0], typeof canonical[0], typeof canonical[0]];
    expect(closedCount(canonical, '15m', a.t)).toBe(0);
    expect(closedCount(canonical, '15m', a.t + 900_000)).toBe(1);
    expect(closedCount(canonical, '15m', b.t + 899_999)).toBe(1);
    expect(closedCount(canonical, '15m', c.t + 900_000)).toBe(3);
    expect(closedCount(canonical, '15m', d.t + 10 * 900_000)).toBe(4);
    expect(closedCount([], '15m', 1e15)).toBe(0);
  });
  it('coincide con onlyClosed para cualquier hora', () => {
    for (let now = canonical[0]!.t - 1000; now < canonical[3]!.t + 2_000_000; now += 123_457) {
      expect(closedCount(canonical, '15m', now)).toBe(onlyClosed(canonical, '15m', now).length);
    }
  });
});

describe('findGaps', () => {
  it('serie continua: sin huecos', () => {
    expect(findGaps(canonical, '15m')).toEqual([]);
  });
  it('detecta cuántas velas faltan y dónde', () => {
    const holed = [canonical[0]!, canonical[3]!];
    expect(findGaps(holed, '15m')).toEqual([{ after: canonical[0]!.t, missing: 2 }]);
  });
});
