import { escapeHtml } from '../adapters/notify/telegram';
import type { RulesConfig } from '../core/config';
import { episodeEnd } from '../core/trend/episode';
import { evaluateTrendEntry, evaluateTrendExit, planTrend } from '../core/trend/trend';
import { TF_MS, type Candle } from '../core/types';
import { ProviderError, type MarketDataPort } from '../ports/market';
import type { NotifierPort } from '../ports/notify';
import type { StatePort } from '../ports/state';
import { formatEntryAlert, formatExitAlert, signalId } from './alerts';

/** Velas diarias que se piden por símbolo: de sobra para el canal de 55 días + ATR + el seguimiento de la tendencia vigente. */
const LIMIT = 200;
const DAY = TF_MS['1d'];
const DONE_KEY = 'daily_done_t';

export interface DailyDeps {
  provider: MarketDataPort;
  notifier: NotifierPort;
  state: StatePort;
  symbols: readonly string[];
  cfg: RulesConfig;
  /** riesgo por operación en USDT, solo para dimensionar el ejemplo del aviso */
  riskAmount: number;
  /** instante del cron (`event.scheduledTime`) */
  now: number;
  /** en el último intento del día, si algo falló se avisa por Telegram (una sola vez) */
  lastAttempt: boolean;
}

export interface DailyReport {
  /** apertura de la vela diaria que se evaluó */
  candleT: number;
  /** ya se había completado esta vela: no se hizo nada */
  skipped: boolean;
  entries: string[];
  exits: string[];
  /** entradas no avisadas porque la tendencia anterior del símbolo sigue vigente */
  suppressed: string[];
  problems: string[];
}

const errText = (e: unknown) => (e instanceof ProviderError ? e.kind : e instanceof Error ? e.message : 'error desconocido');
const base = (s: string) => s.replace('-USDT-PERP', '');

/**
 * Evaluación diaria. Se ejecuta varias veces por día (reintentos del cron) y es IDEMPOTENTE: la señal se identifica por
 * `símbolo:vela`, un aviso ya enviado no se repite, y cuando una corrida termina sin problemas las siguientes no hacen nada.
 * El tiempo entra por parámetro (`now`); nunca lee el reloj.
 */
export async function runDaily(d: DailyDeps): Promise<DailyReport> {
  const candleT = Math.floor(d.now / DAY) * DAY - DAY; // última vela diaria que ya debe estar cerrada
  const report: DailyReport = { candleT, skipped: false, entries: [], exits: [], suppressed: [], problems: [] };

  if ((await d.state.getMeta(DONE_KEY)) === String(candleT)) return { ...report, skipped: true };

  // Avisos de entrada pendientes de días anteriores: el precio ya no vale, se descartan (no se mandan tarde).
  for (const p of await d.state.pendingNotifications()) {
    if (p.candleT !== candleT) {
      await d.state.markNotified(p.id, d.now);
      console.warn(`Aviso vencido descartado: ${p.id}`);
    }
  }

  const paused = await d.state.isPaused();
  const open = await d.state.openPositions();

  const results = await Promise.all(
    d.symbols.map(async (symbol) => {
      try {
        return { symbol, candles: (await d.provider.getCandles(symbol, '1d', LIMIT, d.now)) as readonly Candle[] };
      } catch (e) {
        return { symbol, error: errText(e) };
      }
    }),
  );

  for (const r of results) {
    const name = base(r.symbol);
    if (!r.candles) {
      report.problems.push(`${name}: sin datos (${r.error})`);
      continue;
    }
    const candles = r.candles;
    if (candles[candles.length - 1]?.t !== candleT) {
      report.problems.push(`${name}: la última vela cerrada no es la esperada (datos desactualizados)`);
      continue;
    }

    // 1) SALIDAS de posiciones abiertas: siempre, aunque esté en pausa (es lo que protege).
    for (const pos of open.filter((p) => p.symbol === r.symbol)) {
      const x = evaluateTrendExit(candles, pos.side, d.cfg);
      if (!x.exit || pos.exitNotifiedT === candleT) continue;
      try {
        const a = formatExitAlert(r.symbol, pos.id, pos.side, x);
        await d.notifier.send(a.text, { buttons: a.buttons });
        await d.state.markExitNotified(pos.id, candleT);
        report.exits.push(pos.id);
      } catch (e) {
        report.problems.push(`${name}: no se pudo enviar el aviso de salida (${errText(e)})`);
      }
    }

    // 2) ENTRADAS nuevas (no en pausa).
    if (paused) continue;
    const sig = evaluateTrendEntry(candles, d.cfg);
    if (!sig.pass) continue;
    const e = sig.entry;
    const id = signalId(r.symbol, e.candleT);
    const prev = await d.state.latestSignalBefore(r.symbol, e.candleT);
    if (prev && episodeEnd(candles, prev, d.cfg) === undefined) {
      report.suppressed.push(id);
      continue;
    }
    const planned = planTrend(e, d.riskAmount, d.cfg);
    if (!planned.pass) {
      report.problems.push(`${name}: señal sin plan (${planned.reason})`);
      continue;
    }
    const isNew = await d.state.insertSignal({
      id,
      symbol: r.symbol,
      side: e.side,
      candleT: e.candleT,
      entry: e.entry,
      stop: e.stop,
      r: e.stopDist,
      rulesVersion: planned.plan.rulesVersion,
      createdAt: d.now,
    });
    if (!isNew && (await d.state.getSignal(id))?.notifiedAt !== undefined) continue; // ya avisada en un intento anterior
    try {
      const a = formatEntryAlert(r.symbol, e.candleT, planned.plan, e.brokenLevel, d.cfg);
      await d.notifier.send(a.text, { buttons: a.buttons });
      await d.state.markNotified(id, d.now);
      report.entries.push(id);
    } catch (err) {
      report.problems.push(`${name}: no se pudo enviar el aviso de entrada (${errText(err)}); se reintenta`);
    }
  }

  if (report.problems.length === 0) {
    await d.state.setMeta(DONE_KEY, String(candleT));
  } else if (d.lastAttempt) {
    // Último intento del día y sigue fallando: un único aviso para que no pase inadvertido.
    await d.notifier
      .send(`⚠️ No pude completar la evaluación diaria:\n${report.problems.map((p) => `• ${escapeHtml(p)}`).join('\n')}`)
      .catch(() => undefined);
  }
  return report;
}
