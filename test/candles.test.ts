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
