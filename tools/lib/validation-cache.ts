import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchBybitFunding, fetchBybitInstruments, type FundingEvent, type InstrumentInfo } from '../../src/adapters/market/history';

mkdirSync('data', { recursive: true });

interface InstrumentsFile {
  fetchedAt: number;
  items: InstrumentInfo[];
}
interface FundingFile {
  fromMs: number;
  toMs: number;
  events: FundingEvent[];
}
export interface ValidationMeta {
  /** corte congelado de los datos (ms, frontera de día UTC): todo lo posterior no existe para el estudio */
  cutoff: number;
}

const INSTRUMENTS = 'data/instruments.json';
const META = 'data/validation-meta.json';

/** Lista de contratos (vivos y dados de baja). Con `online` se vuelve a bajar y se congela; si no, se usa la copia. */
export async function instruments(online: boolean): Promise<InstrumentInfo[]> {
  if (!online) {
    if (!existsSync(INSTRUMENTS)) throw new Error('No hay data/instruments.json: corré `npm run validate -- universe --online`');
    return (JSON.parse(readFileSync(INSTRUMENTS, 'utf8')) as InstrumentsFile).items;
  }
  const items = await fetchBybitInstruments();
  writeFileSync(INSTRUMENTS, JSON.stringify({ fetchedAt: Date.now(), items } satisfies InstrumentsFile));
  return items;
}

export function readMeta(): ValidationMeta | undefined {
  return existsSync(META) ? (JSON.parse(readFileSync(META, 'utf8')) as ValidationMeta) : undefined;
}
export function writeMeta(m: ValidationMeta): void {
  writeFileSync(META, JSON.stringify(m));
}

/** Funding de un símbolo entre fromMs y toMs, con caché. Con `offline` solo lee la caché (undefined si no hay). */
export async function funding(symbol: string, fromMs: number, toMs: number, offline: boolean, pauseMs = 250): Promise<FundingEvent[] | undefined> {
  const file = `data/bybit-${symbol}-funding.json`;
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as FundingFile;
    if (c.fromMs <= fromMs && c.toMs >= toMs) return c.events;
  }
  if (offline) return undefined;
  const events = await fetchBybitFunding(symbol, fromMs, toMs, { pauseMs });
  writeFileSync(file, JSON.stringify({ fromMs, toMs, events } satisfies FundingFile));
  return events;
}
