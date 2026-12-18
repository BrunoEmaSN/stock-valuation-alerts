import { ProviderError } from '../../ports/errors';
import type { RatePort } from '../../ports/sources';
import { getText, type FetchFn } from '../http';

/**
 * Último rendimiento del bono a 10 años con fecha <= `asOf` en el CSV oficial de tasas diarias del Tesoro (columna
 * "10 Yr", en %). Fechas MM/DD/AAAA.
 */
export function parseTreasuryCsv(csv: string, asOf: string): { date: string; value: number } | undefined {
  const lines = csv.trim().split(/\r?\n/);
  const header = (lines[0] ?? '').split(',').map((h) => h.replace(/"/g, '').trim());
  const col = header.indexOf('10 Yr');
  if (header[0] !== 'Date' || col < 0) throw new ProviderError('treasury', 'parse', 'el CSV no tiene las columnas "Date" y "10 Yr"');
  let best: { date: string; value: number } | undefined;
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((cells[0] ?? '').trim());
    if (!m) throw new ProviderError('treasury', 'parse', `fecha inválida en el CSV: "${cells[0] ?? ''}"`);
    const date = `${m[3]}-${m[1]}-${m[2]}`;
    const raw = (cells[col] ?? '').trim();
    // celda vacía = ese día no se publicó el plazo: no es un dato
    if (!raw || date > asOf) continue;
    const pct = Number(raw);
    if (!Number.isFinite(pct)) throw new ProviderError('treasury', 'parse', `tasa inválida en el CSV: "${raw}"`);
    if (!best || date > best.date) best = { date, value: pct / 100 };
  }
  return best;
}

export interface TreasuryOpts {
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/** Tesoro de EE.UU. (oficial, sin clave): primera fuente de la tasa. A principios de enero mira también el año anterior. */
export class TreasuryTenYear implements RatePort {
  readonly name = 'treasury';
  constructor(private readonly opts: TreasuryOpts = {}) {}

  private async year(y: number): Promise<string> {
    const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
    return getText('treasury', url, { timeoutMs: this.opts.timeoutMs ?? 15_000, ...(this.opts.fetchFn ? { fetchFn: this.opts.fetchFn } : {}) });
  }

  async tenYear(asOf: string): Promise<{ date: string; value: number }> {
    const y = Number(asOf.slice(0, 4));
    const found = parseTreasuryCsv(await this.year(y), asOf) ?? parseTreasuryCsv(await this.year(y - 1), asOf);
    if (!found) throw new ProviderError('treasury', 'parse', `sin dato del bono hasta ${asOf}`);
    return found;
  }
}
