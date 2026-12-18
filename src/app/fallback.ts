import { ProviderError } from '../ports/errors';

export interface Sourced<T> {
  value: T;
  /** de qué fuente salió (spec §4.1: cada resultado lo guarda) */
  source: string;
  /** fuentes anteriores que fallaron, con su error clasificado */
  failures: { source: string; error: string }[];
}

export class AllSourcesFailed extends Error {
  constructor(
    readonly what: string,
    readonly failures: { source: string; error: string }[],
  ) {
    super(`${what}: ninguna fuente respondió (${failures.map((f) => `${f.source}: ${f.error}`).join('; ') || 'sin fuentes configuradas'})`);
    this.name = 'AllSourcesFailed';
  }
}

/**
 * Prueba las fuentes en orden y devuelve la primera que responde y pasa la validación. Solo un `ProviderError` (falla de
 * la fuente) pasa a la siguiente; cualquier otro error es un bug y se propaga.
 */
export async function firstOk<T>(what: string, sources: readonly { name: string; run: () => Promise<T> }[]): Promise<Sourced<T>> {
  const failures: { source: string; error: string }[] = [];
  for (const s of sources) {
    try {
      return { value: await s.run(), source: s.name, failures };
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      failures.push({ source: s.name, error: `${e.kind}${e.status ? ` ${e.status}` : ''}` });
    }
  }
  throw new AllSourcesFailed(what, failures);
}
