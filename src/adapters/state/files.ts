/**
 * Estado entre corridas en archivos (la carpeta es la rama `estado`, que el workflow trae y sube con git):
 * - `public.json`: parte pública en claro (categorías, día procesado, fallas). Nunca la cartera.
 * - `private.enc`: parte privada cifrada (fechas de mensajes y botones).
 * - `fichas.json`: la última evaluación de cada acción de la lista (datos públicos), para el botón "Ver detalle".
 * - `informes/<TICKER>.json`: el informe a pedido de cada acción (spec §6.7).
 * Todo se valida con zod al leer.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunState } from '../../core/alerts/decide';
import type { LeadershipProfile } from '../../core/insiders';
import type { Informe } from '../../core/report';
import { decryptJson, encryptJson } from './crypto';
import { fichasSchema, privateStateSchema, profileSchema, publicStateSchema, type Ficha, type Fichas } from './schemas';

export type { Ficha, Fichas };

/** Solo letras, números y guion: el ticker es parte de una ruta. */
const TICKER_FILE_RE = /^[A-Z][A-Z0-9-]{0,9}$/;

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

  /** Guarda cada informe en `informes/<TICKER>.json` (datos públicos de la SEC; nunca dice si está en la cartera). */
  async saveInformes(informes: readonly Informe[]): Promise<void> {
    const dir = join(this.dir, 'informes');
    await mkdir(dir, { recursive: true });
    for (const inf of informes) {
      if (!TICKER_FILE_RE.test(inf.ticker)) throw new Error(`ticker inválido para un nombre de archivo: "${inf.ticker}"`);
      await writeFile(join(dir, `${inf.ticker}.json`), `${JSON.stringify(inf)}\n`);
    }
  }

  async save(state: RunState, fichas: Fichas): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, 'public.json'), `${JSON.stringify(publicStateSchema.parse(state.public), null, 2)}\n`);
    await writeFile(join(this.dir, 'private.enc'), `${await encryptJson(privateStateSchema.parse(state.private), this.key)}\n`);
    await writeFile(join(this.dir, 'fichas.json'), `${JSON.stringify(fichas, null, 2)}\n`);
  }
}

/**
 * Trayectorias escritas por IA de los informes guardados en `dir` (`<TICKER>.json`), para reutilizarlas si son recientes
 * (spec §6.7.3). Un informe viejo, roto o sin trayectoria simplemente no aporta (se vuelve a pedir a la IA).
 */
export async function readProfiles(dir: string): Promise<Record<string, LeadershipProfile>> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return {};
  }
  const out: Record<string, LeadershipProfile> = {};
  for (const name of names) {
    const m = /^([A-Z][A-Z0-9-]{0,9})\.json$/.exec(name);
    if (!m?.[1]) continue;
    try {
      const raw = JSON.parse(await readFile(join(dir, name), 'utf8')) as { people?: { profile?: { ok?: boolean; value?: unknown } } };
      const p = raw.people?.profile;
      if (p?.ok !== true) continue;
      const parsed = profileSchema.safeParse(p.value);
      if (parsed.success) out[m[1]] = parsed.data;
    } catch {
      // archivo ilegible: sin trayectoria previa
    }
  }
  return out;
}
