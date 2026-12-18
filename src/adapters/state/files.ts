/**
 * Estado entre corridas en archivos (la carpeta es la rama `estado`, que el workflow trae y sube con git):
 * - `public.json`: parte pública en claro (categorías, día procesado, fallas). Nunca la cartera.
 * - `private.enc`: parte privada cifrada (fechas de mensajes y botones).
 * - `fichas.json`: la última evaluación de cada acción de la lista (datos públicos), para el botón "Ver detalle".
 * Todo se valida con zod al leer.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunState } from '../../core/alerts/decide';
import { decryptJson, encryptJson } from './crypto';
import { fichasSchema, privateStateSchema, publicStateSchema, type Ficha, type Fichas } from './schemas';

export type { Ficha, Fichas };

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
    const p = publicStateSchema.safeParse(JSON.parse(pub));
    if (!p.success) throw new Error(`public.json inválido: ${p.error.issues[0]?.path.join('.') ?? ''} ${p.error.issues[0]?.message ?? ''}`);
    const enc = await readIfExists(join(this.dir, 'private.enc'));
    // sin parte privada (p. ej. se borró): lo benigno es olvidar las fechas de mensajes
    const priv = enc === undefined ? {} : privateStateSchema.parse(await decryptJson(enc, this.key));
    return { public: p.data, private: priv };
  }

  async loadFichas(): Promise<Fichas | null> {
    const raw = await readIfExists(join(this.dir, 'fichas.json'));
    if (raw === undefined) return null;
    return fichasSchema.parse(JSON.parse(raw));
  }

  async save(state: RunState, fichas: Fichas): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, 'public.json'), `${JSON.stringify(publicStateSchema.parse(state.public), null, 2)}\n`);
    await writeFile(join(this.dir, 'private.enc'), `${await encryptJson(privateStateSchema.parse(state.private), this.key)}\n`);
    await writeFile(join(this.dir, 'fichas.json'), `${JSON.stringify(fichas, null, 2)}\n`);
  }
}
