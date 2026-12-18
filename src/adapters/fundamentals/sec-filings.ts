/**
 * Presentaciones de la SEC para el equipo directivo (spec §6.7): el listado `submissions` y los formularios 4 (XML).
 * Público y gratis; exige User-Agent con email y no más de 10 pedidos por segundo (se espera entre pedidos).
 */
import { z } from 'zod';
import type { InsiderFiling } from '../../core/insiders';
import { ProviderError } from '../../ports/errors';
import type { FilingRef, FilingsPort } from '../../ports/sources';
import { getJson, getText, type FetchFn } from '../http';
import { padCik } from './sec';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const submissionsSchema = z.object({
  filings: z.object({
    recent: z.object({
      accessionNumber: z.array(z.string().regex(/^\d{10}-\d{2}-\d{6}$/)),
      filingDate: z.array(date),
      form: z.array(z.string()),
      items: z.array(z.string()),
      primaryDocument: z.array(z.string()),
    }),
    files: z.array(z.object({ name: z.string() })).default([]),
  }),
});

const transactionSchema = z.object({
  date,
  code: z.string().regex(/^[A-Z]$/),
  shares: z.number().finite().min(0),
  price: z.number().finite().min(0).nullable(),
  acquired: z.boolean(),
  ownedAfter: z.number().finite().min(0).nullable(),
  holding: z.string().min(1).max(300),
});
const insiderFilingSchema = z.object({
  accession: z.string(),
  filed: date,
  ownerCik: z.string().regex(/^\d{1,10}$/),
  ownerName: z.string().min(1).max(200),
  title: z.string().max(200),
  plan10b5: z.boolean(),
  transactions: z.array(transactionSchema),
});

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string =>
  s
    .replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ENTITIES[e] ?? '')
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();

/** Contenido del primer `<name>…</name>` (sin atributos raros: el formulario 4 es un esquema fijo de la SEC). */
function block(xml: string, name: string): string | undefined {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m?.[1];
}
function blocks(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1] ?? '');
}
/** Texto de `<name>`, o de su `<value>` si lo tiene (así vienen los montos y fechas). */
function text(xml: string, name: string): string | undefined {
  const b = block(xml, name);
  if (b === undefined) return undefined;
  const v = block(b, 'value');
  const t = decode(v ?? b.replace(/<[^>]*>/g, ''));
  return t === '' ? undefined : t;
}
const flag = (xml: string, name: string): boolean => /^(1|true)$/i.test(text(xml, name) ?? '');
function num(xml: string, name: string): number | null {
  const t = text(xml, name);
  if (t === undefined) return null;
  const n = Number(t.replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new ProviderError('sec', 'parse', `formulario 4: ${name} no es un número`);
  return n;
}

/** Lee el XML de un formulario 4 (solo la tabla de acciones no derivadas). Exportada para los tests. */
export function parseForm4(xml: string, ref: Pick<FilingRef, 'accession' | 'filed'>): InsiderFiling {
  if (!xml.includes('<ownershipDocument')) throw new ProviderError('sec', 'parse', 'el documento no es un formulario 4 en XML');
  const owner = block(xml, 'reportingOwner') ?? '';
  const rel = block(owner, 'reportingOwnerRelationship') ?? '';
  const title =
    text(rel, 'officerTitle') ?? (flag(rel, 'isDirector') ? 'Director' : flag(rel, 'isTenPercentOwner') ? 'Accionista del 10 %' : (text(rel, 'otherText') ?? ''));
  const transactions = blocks(block(xml, 'nonDerivativeTable') ?? '', 'nonDerivativeTransaction').map((t) => {
    const direct = text(t, 'directOrIndirectOwnership') !== 'I';
    return {
      date: (text(t, 'transactionDate') ?? '').slice(0, 10),
      code: text(t, 'transactionCode') ?? '',
      shares: num(t, 'transactionShares') ?? Number.NaN,
      price: num(t, 'transactionPricePerShare'),
      acquired: text(t, 'transactionAcquiredDisposedCode') === 'A',
      ownedAfter: num(t, 'sharesOwnedFollowingTransaction'),
      holding: direct ? 'D' : `I:${text(t, 'natureOfOwnership') ?? ''}`,
    };
  });
  const parsed = insiderFilingSchema.safeParse({
    accession: ref.accession,
    filed: ref.filed,
    ownerCik: (text(owner, 'rptOwnerCik') ?? '').replace(/^0+(?=\d)/, ''),
    ownerName: text(owner, 'rptOwnerName') ?? '',
    title,
    plan10b5: flag(xml, 'aff10b5One'),
    transactions,
  });
  if (!parsed.success) throw new ProviderError('sec', 'parse', `formulario 4 ${ref.accession} con forma inesperada: ${parsed.error.issues[0]?.path.join('.')}`);
  return parsed.data;
}

export interface SecFilingsOpts {
  userAgent: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  /** espera mínima entre pedidos (la SEC permite 10 por segundo) */
  minIntervalMs?: number;
  /** para los tests */
  sleep?: (ms: number) => Promise<void>;
}

export class SecFilings implements FilingsPort {
  readonly name = 'sec';
  private readonly userAgent: string;
  private last = 0;
  constructor(private readonly opts: SecFilingsOpts) {
    this.userAgent = opts.userAgent.trim();
    if (!this.userAgent) throw new ProviderError('sec', 'unsupported', 'falta SEC_USER_AGENT ("Nombre email")');
  }

  private async pace(): Promise<void> {
    const wait = this.last + (this.opts.minIntervalMs ?? 120) - Date.now();
    if (wait > 0) await (this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(wait);
    this.last = Date.now();
  }
  private http() {
    return { headers: { 'user-agent': this.userAgent }, timeoutMs: this.opts.timeoutMs ?? 30_000, ...(this.opts.fetchFn ? { fetchFn: this.opts.fetchFn } : {}) };
  }

  async list(cik: string): Promise<{ filings: FilingRef[]; coversFrom: string }> {
    await this.pace();
    const raw = await getJson('sec', `https://data.sec.gov/submissions/CIK${padCik(cik)}.json`, this.http());
    const parsed = submissionsSchema.safeParse(raw);
    if (!parsed.success) throw new ProviderError('sec', 'parse', 'listado de presentaciones con forma inesperada');
    const r = parsed.data.filings.recent;
    const n = r.accessionNumber.length;
    if ([r.filingDate, r.form, r.items, r.primaryDocument].some((a) => a.length !== n)) throw new ProviderError('sec', 'parse', 'listado de presentaciones desparejo');
    const filings: FilingRef[] = r.accessionNumber.map((accession, i) => ({
      accession,
      filed: r.filingDate[i] as string,
      form: r.form[i] as string,
      items: (r.items[i] as string).split(',').map((x) => x.trim()).filter(Boolean),
      primaryDocument: r.primaryDocument[i] as string,
    }));
    const oldest = filings.reduce((m, f) => (f.filed < m ? f.filed : m), '9999-12-31');
    // si hay archivos con presentaciones más viejas, el listado reciente cubre entero solo desde su fecha más vieja
    return { filings, coversFrom: parsed.data.filings.files.length ? oldest : '0000-01-01' };
  }

  documentUrl(cik: string, ref: FilingRef): string {
    // el documento principal del formulario 4 viene como "xslF345X06/form4.xml" (la versión con estilo); el XML está sin el prefijo
    const doc = ref.form === '4' ? (ref.primaryDocument.split('/').pop() ?? '') : ref.primaryDocument;
    if (!/^[\w.-]+$/.test(doc)) throw new ProviderError('sec', 'parse', `documento con nombre inesperado: "${doc}"`);
    return `https://www.sec.gov/Archives/edgar/data/${Number(padCik(cik))}/${ref.accession.replace(/-/g, '')}/${doc}`;
  }

  async insiderFiling(cik: string, ref: FilingRef): Promise<InsiderFiling> {
    await this.pace();
    return parseForm4(await getText('sec', this.documentUrl(cik, ref), this.http()), ref);
  }
}
