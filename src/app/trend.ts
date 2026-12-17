import { rulesVersion, type RulesConfig } from '../core/config';
import { atr } from '../core/indicators/atr';
import { evaluateTrendEntry, nextTrendLevels, planTrend } from '../core/trend/trend';
import { TF_MS, type Candle } from '../core/types';
import { ProviderError, type MarketDataPort } from '../ports/market';

/** Velas que pide el informe: de sobra para el canal más largo + ATR. */
const LIMIT = 200;
const fmt = (x: number) => (Math.abs(x) >= 1000 ? x.toFixed(1) : Math.abs(x) >= 10 ? x.toFixed(2) : x.toFixed(4));
const iso = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

export interface TrendSymbolData {
  symbol: string;
  /** velas diarias CERRADAS, ascendentes; o el error al bajarlas */
  candles?: readonly Candle[];
  error?: string;
}

export interface TrendReportInput {
  now: number;
  cfg: RulesConfig;
  /** riesgo por operación (moneda de cotización) solo para mostrar el tamaño de ejemplo */
  riskAmount: number;
  symbols: readonly TrendSymbolData[];
}

/** Informe de tendencia diaria: señales de la última vela cerrada y niveles que se vigilan mañana. Puro: mismo input, mismo texto. */
export function formatTrend(i: TrendReportInput): string {
  const { cfg } = i;
  const t = cfg.trend;
  const out: string[] = [];
  out.push(`=== TENDENCIA DIARIA · ${iso(i.now)} · reglas ${rulesVersion(cfg)} ===`);
  out.push(`Ruptura de ${t.entryPeriod} días · salida a ${t.exitPeriod} días · stop ${t.stopAtr} ATR (1R)${t.longOnly ? ' · solo long' : ''} · el día cierra a las 00:00 UTC (21:00 Argentina)`);
  out.push('Los parámetros son una convención (tortugas), no están ajustados; la evidencia es positiva pero marginal (ver MEMORY.md).');
  out.push('');

  const day = TF_MS['1d'];
  const expectedLast = Math.floor(i.now / day) * day - day; // apertura de la última vela diaria que ya debería estar cerrada
  const signals: string[] = [];
  const rest: string[] = [];
  const problems: string[] = [];

  for (const s of i.symbols) {
    const name = s.symbol.replace('-USDT-PERP', '');
    if (!s.candles) {
      problems.push(`  ${name.padEnd(5)} sin datos: ${s.error ?? 'error desconocido'}`);
      continue;
    }
    const last = s.candles[s.candles.length - 1];
    if (!last) {
      problems.push(`  ${name.padEnd(5)} sin velas`);
      continue;
    }
    if (last.t !== expectedLast) {
      problems.push(`  ${name.padEnd(5)} datos desactualizados: la última vela cerrada es ${iso(last.t)} y se esperaba ${iso(expectedLast)}`);
      continue;
    }
    const r = evaluateTrendEntry(s.candles, cfg);
    if (r.pass) {
      const e = r.entry;
      const p = planTrend(e, i.riskAmount, cfg);
      signals.push(
        `  ${name.padEnd(5)} ${e.side.toUpperCase()}  cierre ${fmt(e.entry)} rompió el canal de ${t.entryPeriod} días (${fmt(e.brokenLevel)})`,
        `        stop ${fmt(e.stop)} · 1R = ${fmt(e.stopDist)} (${((e.stopDist / e.entry) * 100).toFixed(1)}% del precio)${p.pass ? ` · con ${i.riskAmount} USDT de riesgo: tamaño ${p.plan.size.toFixed(4)}` : ''}`,
      );
      continue;
    }
    const lv = nextTrendLevels(s.candles, cfg);
    const a = atr(s.candles, t.atrPeriod)[s.candles.length - 1] ?? Number.NaN;
    const away = (x: number) => (Number.isFinite(a) && a > 0 ? `${(Math.abs(x - last.c) / a).toFixed(1)} ATR` : '?');
    rest.push(
      `  ${name.padEnd(5)} cierre ${fmt(last.c)} · mañana: long si cierra > ${fmt(lv.longEntryAbove)} (${away(lv.longEntryAbove)})` +
        `${t.longOnly ? '' : ` · short si < ${fmt(lv.shortEntryBelow)} (${away(lv.shortEntryBelow)})`}`,
      `        si estás long, salís con un cierre < ${fmt(lv.longExitBelow)}${t.longOnly ? '' : ` · si estás short, con un cierre > ${fmt(lv.shortExitAbove)}`}`,
    );
  }

  out.push(signals.length ? `SEÑALES NUEVAS (${signals.length ? 'última vela diaria cerrada' : ''})` : 'SEÑALES NUEVAS: ninguna');
  out.push(...signals);
  if (rest.length) {
    out.push('', 'SIN SEÑAL (niveles que se vigilan en el próximo cierre diario)');
    out.push(...rest);
  }
  if (problems.length) {
    out.push('', 'PROBLEMAS (no se evaluaron)');
    out.push(...problems);
  }
  return out.join('\n');
}

/** Baja las velas diarias de cada símbolo (un error en uno no frena a los demás) y arma el informe. Única parte con red. */
export async function trendNow(i: {
  provider: MarketDataPort;
  symbols: readonly string[];
  now: number;
  cfg: RulesConfig;
  riskAmount: number;
}): Promise<string> {
  const symbols: TrendSymbolData[] = await Promise.all(
    i.symbols.map(async (symbol): Promise<TrendSymbolData> => {
      try {
        return { symbol, candles: await i.provider.getCandles(symbol, '1d', LIMIT, i.now) };
      } catch (e) {
        return { symbol, error: e instanceof ProviderError ? `${e.kind}` : e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  return formatTrend({ now: i.now, cfg: i.cfg, riskAmount: i.riskAmount, symbols });
}
