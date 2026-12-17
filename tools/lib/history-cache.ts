import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchBybitHistory } from '../../src/adapters/market/history';
import { TF_MS, type Candle, type Tf } from '../../src/core/types';

interface Cache {
  fromMs: number;
  candles: Candle[];
}

export interface HistoryOpts {
  /** ignorar la caché y volver a bajar */
  refresh?: boolean;
  /** usar la caché aunque no esté al día (datos congelados: resultados reproducibles) */
  offline?: boolean;
  /** último instante a pedir: para contratos dados de baja (la API no devuelve nada "hasta ahora") */
  toMs?: number;
}

/**
 * Velas de un timeframe desde `needFrom` hasta `now`, con caché en data/ (ignorada por git).
 * La caché sirve si cubre desde `needFrom` y, salvo en modo `offline`, llega hasta hace menos de 2 velas.
 */
export async function history(symbol: string, tf: Tf, needFrom: number, now: number, opts: HistoryOpts = {}): Promise<Candle[]> {
  const { refresh = false, offline = false } = opts;
  mkdirSync('data', { recursive: true });
  const file = `data/bybit-${symbol}-${tf}.json`;
  if (!refresh && existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as Cache;
    const last = c.candles[c.candles.length - 1];
    const until = Math.min(now, opts.toMs ?? now);
    if (c.fromMs <= needFrom && last && (offline || last.t + 2 * TF_MS[tf] >= until)) return c.candles;
    if (offline) throw new Error(`modo sin red: la caché de ${symbol} ${tf} no cubre desde ${new Date(needFrom).toISOString().slice(0, 10)}`);
  }
  if (offline) throw new Error(`modo sin red: no hay caché de ${symbol} ${tf}`);
  console.error(`  bajando ${symbol} ${tf}…`);
  const candles = await fetchBybitHistory(symbol, tf, needFrom, now, opts.toMs !== undefined ? { toMs: opts.toMs } : {});
  writeFileSync(file, JSON.stringify({ fromMs: needFrom, candles } satisfies Cache));
  return candles;
}
