import { prng } from './strategies';

export interface BootCI {
  n: number;
  mean: number;
  lo: number;
  hi: number;
  /** fracción de remuestreos con media <= 0 */
  pLe0: number;
}

/**
 * Bootstrap POR CLÚSTERES de la media agrupada. Cada remuestreo elige clústeres (p. ej. símbolos) con reemplazo y, dentro de
 * cada uno, operaciones con reemplazo; la media es la de todas las operaciones elegidas. Como los símbolos cripto se mueven
 * juntos, remuestrear operaciones sueltas daría un intervalo demasiado angosto.
 * Determinista: misma `seed`, mismo resultado.
 */
export function clusterBootstrapMean(groups: readonly (readonly number[])[], reps = 5000, seed = 1): BootCI {
  const g = groups.filter((x) => x.length > 0);
  const all = g.flat();
  const n = all.length;
  if (n === 0) return { n: 0, mean: Number.NaN, lo: Number.NaN, hi: Number.NaN, pLe0: Number.NaN };
  const mean = all.reduce((a, b) => a + b, 0) / n;
  const means: number[] = [];
  let k = 0;
  for (let b = 0; b < reps; b++) {
    let sum = 0;
    let cnt = 0;
    for (let c = 0; c < g.length; c++) {
      const cl = g[Math.floor(prng(seed, k++) * g.length)] as readonly number[];
      for (let j = 0; j < cl.length; j++) {
        sum += cl[Math.floor(prng(seed, k++) * cl.length)] as number;
        cnt++;
      }
    }
    means.push(sum / cnt);
  }
  means.sort((x, y) => x - y);
  return {
    n,
    mean,
    lo: means[Math.floor(reps * 0.025)] as number,
    hi: means[Math.min(reps - 1, Math.floor(reps * 0.975))] as number,
    pLe0: means.filter((m) => m <= 0).length / reps,
  };
}
