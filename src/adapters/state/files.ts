/**
 * Estado entre corridas en archivos (la carpeta es la rama `estado`, que el workflow trae y sube con git):
 * - `public.json`: parte pública en claro (categorías, día procesado, fallas). Nunca la cartera.
 * - `private.enc`: parte privada cifrada (fechas de mensajes y botones).
 * - `fichas.json`: la última evaluación de cada acción de la lista (datos públicos), para el botón "Ver detalle".
 * Todo se valida con zod al leer.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { PrivateState, PublicState, RunState } from '../../core/alerts/decide';
import type { Evaluation } from '../../core/valuation/evaluate';
import type { WatchEntry } from '../../core/valuation/point';
import { decryptJson, encryptJson } from './crypto';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const verdict = z.enum(['barata', 'normal', 'cara', 'sin_datos']);

const publicSchema = z
  .object({
    v: z.literal(1),
    lastProcessedDay: date.optional(),
    lastMonthlyCheck: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    verdicts: z.record(z.string(), verdict),
    failures: z.object({ count: z.number().int().min(0), lastDay: date.optional(), alerted: z.boolean() }).strict(),
  })
  .strict();

const privateSchema = z
  .object({
    lastOtherMessageDay: date.optional(),
    lastMessageDay: date.optional(),
    buttonMessages: z.array(z.object({ messageId: z.number().int(), sentAt: z.number() }).strict()).optional(),
  })
  .strict();

/** Ficha publicada: la evaluación más lo necesario para mostrarla (nombre y múltiplo), nunca si está en la cartera. */
export interface Ficha {
  entry: Pick<WatchEntry, 'ticker' | 'name' | 'primary'>;
  evaluation: Evaluation;
}

export interface Fichas {
  v: 1;
  /** día evaluado de la última corrida */
  asOf: string;
  stocks: Record<string, Ficha>;
}

// Las fichas las escribe esta misma app: se valida la forma general (el detalle lo garantiza el tipo al escribir).
const fichasSchema = z.object({
  v: z.literal(1),
  asOf: date,
  stocks: z.record(z.string(), z.object({ entry: z.object({ ticker: z.string(), name: z.string(), primary: z.enum(['pe', 'ev_ebitda']) }), evaluation: z.object({ ticker: z.string(), asOf: date }).passthrough() })),
});

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export class FileStateStore {
  constructor(
    private readonly dir: string,
    private readonly key: string,
  ) {}

  /** null si no hay estado (primera vez o perdido: sale un resumen completo, por única vez). */
  async load(): Promise<RunState | null> {
    const pub = await readIfExists(join(this.dir, 'public.json'));
    if (pub === undefined) return null;
    const p = publicSchema.safeParse(JSON.parse(pub));
    if (!p.success) throw new Error(`public.json inválido: ${p.error.issues[0]?.path.join('.') ?? ''} ${p.error.issues[0]?.message ?? ''}`);
    const enc = await readIfExists(join(this.dir, 'private.enc'));
    // sin parte privada (p. ej. se borró): lo benigno es olvidar las fechas de mensajes
    const priv = enc === undefined ? {} : privateSchema.parse(await decryptJson(enc, this.key));
    return { public: p.data as PublicState, private: priv as PrivateState };
  }

  async loadFichas(): Promise<Fichas | null> {
    const raw = await readIfExists(join(this.dir, 'fichas.json'));
    if (raw === undefined) return null;
    return fichasSchema.parse(JSON.parse(raw)) as unknown as Fichas;
  }

  async save(state: RunState, fichas: Fichas): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, 'public.json'), `${JSON.stringify(publicSchema.parse(state.public), null, 2)}\n`);
    await writeFile(join(this.dir, 'private.enc'), `${await encryptJson(privateSchema.parse(state.private), this.key)}\n`);
    await writeFile(join(this.dir, 'fichas.json'), `${JSON.stringify(fichas, null, 2)}\n`);
  }
}
