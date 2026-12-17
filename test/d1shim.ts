import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1StatementLike } from '../src/adapters/d1';

/**
 * D1 de mentira respaldado por SQLite REAL (node:sqlite) con las migraciones reales de `migrations/`, en orden.
 * Así los tests ejecutan el mismo SQL que producción. No simula latencia ni límites de D1.
 */
export function newD1(): D1Like {
  const db = new DatabaseSync(':memory:');
  const dir = join(__dirname, '..', 'migrations');
  if (existsSync(dir)) for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, f), 'utf8'));
  const stmt = (sql: string, args: unknown[] = []): D1StatementLike => ({
    bind: (...v) => stmt(sql, v),
    first: async <T>() => ((db.prepare(sql).get(...(args as never[])) as T | undefined) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as never[])) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return { prepare: (sql) => stmt(sql) };
}
