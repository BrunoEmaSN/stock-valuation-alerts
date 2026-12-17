import type { Candle } from '../src/core/types';

/** Interpola linealmente entre puntos [índice, precio] y suma ruido sinusoidal determinístico. */
export function path(points: Array<[number, number]>, noiseAmp = 0, noiseFreq = 0.9): number[] {
  const out: number[] = [];
  for (let k = 1; k < points.length; k++) {
    const [x0, y0] = points[k - 1] as [number, number];
    const [x1, y1] = points[k] as [number, number];
    for (let x = x0; x < x1; x++) out.push(y0 + ((y1 - y0) * (x - x0)) / (x1 - x0));
  }
  const lastPt = points[points.length - 1] as [number, number];
  out.push(lastPt[1]);
  return out.map((p, i) => p + noiseAmp * Math.sin(i * noiseFreq));
}

/** Velas a partir de cierres: apertura = cierre previo; mechas = rangePct del precio. */
export function candlesFromCloses(
  closes: readonly number[],
  opts: { t0?: number; stepMs: number; rangePct?: number },
): Candle[] {
  const t0 = opts.t0 ?? 1_700_000_000_000;
  const r = opts.rangePct ?? 0.004;
  return closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] as number);
    return {
      t: t0 + i * opts.stepMs,
      o,
      h: Math.max(o, c) * (1 + r),
      l: Math.min(o, c) * (1 - r),
      c,
      v: 100,
    };
  });
}

/** PRNG determinístico (mulberry32) solo para tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const M15 = 900_000;
