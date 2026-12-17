import { z } from 'zod';
import type { Verdict } from '../core/valuation/evaluate';
import type { ValuationSnapshot } from '../core/valuation/snapshot';

/**
 * Estado de la valuación de acciones: las fichas (las sube GitHub Actions una vez por semana) y la última categoría de cada
 * acción (para avisar solo cuando cambia). Implementaciones: D1 y memoria, con el mismo contrato de tests.
 */
export interface ValuationStorePort {
  /** Reemplaza TODAS las fichas: las acciones que no vienen se borran (sacarlas de la lista deja de seguirlas). */
  replaceSnapshots(snapshots: readonly ValuationSnapshot[], now: number): Promise<void>;
  listSnapshots(): Promise<ValuationSnapshot[]>;
  verdicts(): Promise<Map<string, Verdict>>;
  setVerdict(ticker: string, verdict: Verdict, now: number): Promise<void>;
  getMeta(key: string): Promise<string | undefined>;
  setMeta(key: string, value: string): Promise<void>;
}

/** Máximo de acciones: cada una es un pedido externo por día y el plan gratuito permite 50 por ejecución (compartidos con la tendencia). */
export const MAX_STOCKS = 25;

const num = z.number().finite();
const nullableNum = num.nullable();

/** Contrato de la ficha: se valida al recibirla (endpoint) y al leerla de la base. */
export const snapshotSchema = z.object({
  v: z.literal(1),
  ticker: z.string().regex(/^[A-Z0-9.\-]{1,12}$/),
  name: z.string().min(1).max(80),
  cik: z.string().regex(/^\d{1,10}$/),
  primary: z.enum(['pe', 'ev_ebitda']),
  sharesPerUnit: num.positive(),
  riskPremium: num.min(0).max(0.5),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  basis: z.enum(['ttm', 'annual']),
  revenue: nullableNum,
  operatingIncome: nullableNum,
  netIncome: nullableNum,
  ebitda: nullableNum,
  fcf: nullableNum,
  debt: nullableNum,
  cash: nullableNum,
  equity: nullableNum,
  shares: num.positive(),
  history: z.array(z.object({ year: z.number().int(), pe: nullableNum, evEbitda: nullableNum })).max(30),
  flags: z.array(z.string().max(400)).max(20),
  builtAt: num,
}) satisfies z.ZodType<ValuationSnapshot>;

export const snapshotsPayload = z.array(snapshotSchema).min(1).max(MAX_STOCKS);
