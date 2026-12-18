/**
 * Lo mínimo de D1 que se usa. `D1Database` de Cloudflare lo cumple y los tests usan SQLite REAL (`node:sqlite`, ver
 * `test/d1shim.ts`) detrás de la misma forma, con las migraciones reales de `migrations/`.
 */
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes?: number } }>;
}

export interface D1Like {
  prepare(sql: string): D1StatementLike;
}
