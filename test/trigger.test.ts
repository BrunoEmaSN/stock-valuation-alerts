import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config';
import { evaluateTrigger, levelKey } from '../src/core/rules/trigger';
import type { Zone } from '../src/core/rules/zone';
import type { Candle, Side } from '../src/core/types';

const k = (o: number, h: number, l: number, c: number): Candle => ({ t: 0, o, h, l, c, v: 1 });
const stamp = (cs: Candle[]): Candle[] => cs.map((c, i) => ({ ...c, t: 1_700_000_000_000 + i * 900_000 }));
const reflect = (K: number) => (c: Candle): Candle => ({ ...c, o: K - c.o, h: K - c.l, l: K - c.h, c: K - c.c });
const reflectZone = (z: Zone, K: number): Zone => ({
  ...z, low: K - z.high, high: K - z.low, mid: K - z.mid,
  levels: z.levels.map((l) => ({ ...l, price: K - l.price })),
});

// atr 2, proximityAtr 0.5 -> tolerancia 1: la zona "toca" hasta 101
const longZone: Zone = { low: 96, high: 100, mid: 98, tools: ['pivot', 'fib'], levels: [], atr: 2 };
const none = new Map<string, number>();
const cfg = DEFAULT_CONFIG;

const above = (n: number) => Array.from({ length: n }, () => k(105, 106, 104, 105));
const run = (side: Side, candles: Candle[], zone: Zone, breaks: ReadonlyMap<string, number> = none, c = cfg) =>
  evaluateTrigger({ side, candles: stamp(candles), zone, breaks, cfg: c });

describe('paso 3: disparador — long', () => {
  it('vela de rechazo: toca la zona, mecha larga abajo, cierra sobre el medio', () => {
    const r = run('long', [...above(11), k(101.5, 102, 97, 101.5)], longZone);
    expect(r).toMatchObject({ pass: true, data: { kind: 'rejection' } });
  });

  it('mecha corta -> sin disparador', () => {
    const r = run('long', [...above(11), k(103, 103.5, 100.5, 101)], longZone);
    expect(r).toMatchObject({ pass: false, reason: 'sin disparador en la última vela' });
  });

  it('si la vela no llega a la zona no hay rechazo', () => {
    const r = run('long', [...above(11), k(106, 106.5, 103, 106)], longZone);
    expect(r.pass).toBe(false);
  });

  it('perforación excesiva (la zona falló) no es rechazo', () => {
    const r = run('long', [...above(11), k(97, 99.5, 90, 99)], longZone);
    expect(r.pass).toBe(false);
  });

  it('cierre por debajo del punto medio de la zona no es rechazo', () => {
    const r = run('long', [...above(11), k(97, 98.5, 94.5, 97.5)], longZone);
    expect(r.pass).toBe(false);
  });

  it('una vela sin rango no rompe nada', () => {
    const r = run('long', [...above(11), k(100, 100, 100, 100)], longZone);
    expect(r.pass).toBe(false);
  });

  it('exige datos suficientes', () => {
    const r = run('long', above(5), longZone);
    expect(r).toMatchObject({ pass: false });
    if (!r.pass) expect(r.reason).toMatch(/datos insuficientes/);
  });

  describe('cambio de estructura', () => {
    const series = (lastClose: number): Candle[] => [
      k(106, 107, 105, 106), k(106, 107, 105, 106), k(106, 107, 105, 106),
      k(106, 106, 104, 105), k(105, 105, 102, 103),
      k(103, 103, 99, 100), // mínimo (toca la zona)
      k(100, 102, 99.5, 101.5), k(101.5, 104, 101, 103.5),
      k(103.5, 105, 103, 104), // pivote alto menor = 105
      k(104, 104.5, 102.5, 103), k(103, 104, 102.8, 103.2),
      k(103.2, Math.max(106, lastClose), 103, lastClose),
    ];
    it('cierre sobre el último pivote menor, tras tocar la zona', () => {
      expect(run('long', series(105.5), longZone)).toMatchObject({
        pass: true,
        data: { kind: 'structure', level: 105 },
      });
    });
    it('sin cierre sobre el pivote no hay disparador', () => {
      expect(run('long', series(104.5), longZone).pass).toBe(false);
    });
    it('si nunca tocó la zona no hay cambio de estructura', () => {
      const far = series(105.5).map((c) => ({ ...c, o: c.o + 20, h: c.h + 20, l: c.l + 20, c: c.c + 20 }));
      expect(run('long', far, longZone).pass).toBe(false);
    });
  });

  describe('ruptura y regla de la primera ruptura', () => {
    const inside = Array.from({ length: 11 }, () => k(98, 98.5, 97.5, 98));
    const series = [...inside, k(98, 101, 97.8, 100.8)]; // cierra sobre el borde alto (100)
    const key = levelKey('long', 100);

    it('la clave de nivel es estable', () => {
      expect(key).toBe('long:100');
      expect(levelKey('long', 100.001)).toBe('long:100');
    });
    it('PRIMERA ruptura: no se opera, pero se informa para que se cuente', () => {
      const r = run('long', series, longZone);
      expect(r).toMatchObject({ pass: false, breakObserved: { levelKey: key, price: 100 } });
      if (!r.pass) expect(r.reason).toMatch(/primera ruptura/);
    });
    it('segunda ruptura (ya hubo una antes): sí se opera', () => {
      const r = run('long', series, longZone, new Map([[key, 1]]));
      expect(r).toMatchObject({ pass: true, data: { kind: 'breakout', level: 100 }, breakObserved: { levelKey: key } });
    });
    it('con skipFirstBreak apagado se opera la primera', () => {
      const c = { ...cfg, trigger: { ...cfg.trigger, breakout: { enabled: true, skipFirstBreak: false } } };
      expect(run('long', series, longZone, none, c).pass).toBe(true);
    });
    it('con breakout apagado no se opera, aunque se sigue informando la ruptura', () => {
      const c = { ...cfg, trigger: { ...cfg.trigger, breakout: { enabled: false, skipFirstBreak: true } } };
      const r = run('long', series, longZone, new Map([[key, 5]]), c);
      expect(r).toMatchObject({ pass: false, breakObserved: { levelKey: key } });
    });
    it('sin cruce no hay ruptura que informar', () => {
      const r = run('long', [...inside, k(98, 98.6, 97.8, 98.2)], longZone);
      expect(r.breakObserved).toBeUndefined();
    });
  });
});

describe('paso 3: disparador — short (espejo exacto del long)', () => {
  const K = 200;
  const shortZone = reflectZone(longZone, K); // 100–104, medio 102

  it('rechazo con mecha superior en una zona de resistencia', () => {
    const candles = [...above(11), k(101.5, 102, 97, 101.5)].map(reflect(K));
    expect(run('short', candles, shortZone)).toMatchObject({ pass: true, data: { kind: 'rejection' } });
  });

  it('un martillo (mecha inferior) no sirve para short', () => {
    const hammer = [...above(11), k(101.5, 102, 97, 101.5)];
    expect(run('short', hammer, shortZone).pass).toBe(false);
  });

  it('cambio de estructura hacia abajo: nivel devuelto en precio real', () => {
    const long = [
      k(106, 107, 105, 106), k(106, 107, 105, 106), k(106, 107, 105, 106),
      k(106, 106, 104, 105), k(105, 105, 102, 103), k(103, 103, 99, 100),
      k(100, 102, 99.5, 101.5), k(101.5, 104, 101, 103.5), k(103.5, 105, 103, 104),
      k(104, 104.5, 102.5, 103), k(103, 104, 102.8, 103.2), k(103.2, 106, 103, 105.5),
    ];
    expect(run('short', long.map(reflect(K)), shortZone)).toMatchObject({
      pass: true,
      data: { kind: 'structure', level: K - 105 },
    });
  });

  it('primera ruptura bajista: clave y precio en términos reales', () => {
    const inside = Array.from({ length: 11 }, () => k(98, 98.5, 97.5, 98));
    const series = [...inside, k(98, 101, 97.8, 100.8)].map(reflect(K));
    const r = run('short', series, shortZone);
    expect(r).toMatchObject({ pass: false, breakObserved: { levelKey: levelKey('short', 100), price: 100 } });
  });
});

describe('desglose de diagnóstico (detail)', () => {
  const detailOf = (r: ReturnType<typeof run>): string[] => (r.pass ? [] : (r.detail ?? []));
  const K = 200;

  it('mecha corta: marca la mecha como fallida y el toque como cumplido', () => {
    const d = detailOf(run('long', [...above(11), k(103, 103.5, 100.5, 101)], longZone));
    expect(d.some((l) => l.startsWith('✔ la vela toca la zona'))).toBe(true);
    expect(d.some((l) => l.startsWith('✘ mecha de rechazo'))).toBe(true);
  });

  it('zona superada por el precio: lo dice explícitamente', () => {
    // long: el cierre cae bajo el borde inferior de la zona (96)
    const d = detailOf(run('long', [...above(11), k(97, 97.5, 93, 94)], longZone));
    expect(d[0]).toMatch(/zona fue superada/);
  });

  it('zona NO superada: no aparece el aviso', () => {
    const d = detailOf(run('long', [...above(11), k(103, 103.5, 100.5, 101)], longZone));
    expect(d.some((l) => /superada/.test(l))).toBe(false);
  });

  it('simetría: el short espejado da el mismo desglose, con precios reales', () => {
    const long = detailOf(run('long', [...above(11), k(97, 97.5, 93, 94)], longZone));
    const shortCandles = [...above(11), k(97, 97.5, 93, 94)].map(reflect(K));
    const short = detailOf(run('short', shortCandles, reflectZone(longZone, K)));
    const strip = (l: string) => l.replace(/[\d.]+/g, '#').replace(/cierre (sobre|bajo)/, 'cierre X');
    expect(short.map(strip)).toEqual(long.map(strip));
    expect(short.find((l) => l.includes('centro de la zona'))).toContain(String(K - longZone.mid));
  });

  it('cuando hay señal no hay desglose', () => {
    const r = run('long', [...above(11), k(101.5, 102, 97, 101.5)], longZone);
    expect(r.pass).toBe(true);
  });
});
