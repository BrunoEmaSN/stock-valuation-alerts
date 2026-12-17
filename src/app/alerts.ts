import { escapeHtml } from '../adapters/notify/telegram';
import type { RulesConfig } from '../core/config';
import type { TrendExit, TrendPlan } from '../core/trend/trend';
import type { Decision } from '../ports/state';
import type { InlineButton } from '../ports/notify';

/** Código corto de cada botón <-> decisión. callback_data = `a:<código>:<signalId>`. */
export const ACTION_CODE: Record<Decision, string> = { long: 'L', short: 'S', none: 'N', closed: 'C' };
const CODE_ACTION = new Map<string, Decision>(Object.entries(ACTION_CODE).map(([d, c]) => [c, d as Decision]));

export const signalId = (symbol: string, candleT: number): string => `${symbol}:${candleT}`;
export const callbackData = (d: Decision, id: string): string => `a:${ACTION_CODE[d]}:${id}`;

export function parseCallbackData(data: string): { decision: Decision; signalId: string } | undefined {
  const m = /^a:([LSNC]):(.+)$/.exec(data);
  const decision = m ? CODE_ACTION.get(m[1] ?? '') : undefined;
  return m && decision ? { decision, signalId: m[2] ?? '' } : undefined;
}

const num = (x: number) => (Math.abs(x) >= 1000 ? x.toFixed(1) : Math.abs(x) >= 10 ? x.toFixed(2) : x.toFixed(4));
const base = (symbol: string) => symbol.replace('-USDT-PERP', '');

export interface Alert {
  text: string;
  buttons: InlineButton[][];
}

/** Aviso de ENTRADA por ruptura del canal diario. Solo informa: la orden la pone Bruno a mano. */
export function formatEntryAlert(symbol: string, candleT: number, plan: TrendPlan, brokenLevel: number, cfg: RulesConfig): Alert {
  const id = signalId(symbol, candleT);
  const t = cfg.trend;
  const dir = plan.side === 'long' ? '🟢 LONG' : '🔴 SHORT';
  const lines = [
    `<b>${dir} ${escapeHtml(base(symbol))}</b> · tendencia diaria`,
    `El cierre diario rompió el ${plan.side === 'long' ? 'máximo' : 'mínimo'} de ${t.entryPeriod} días (${num(brokenLevel)}).`,
    '',
    `Entrada de referencia: <b>${num(plan.entry)}</b> (cierre de la vela)`,
    `Stop: <b>${num(plan.stop)}</b> · 1R = ${num(plan.r)} (${plan.rPct.toFixed(1)}% del precio)`,
    `Tamaño para arriesgar ${plan.riskAmount.toFixed(0)} USDT: ${plan.size.toFixed(4)} (nocional ${plan.notional.toFixed(0)} USDT)`,
    `Salida: cierre ${plan.side === 'long' ? 'bajo el mínimo' : 'sobre el máximo'} de ${t.exitPeriod} días (te aviso).`,
    '',
    '⚠️ Poné el stop en el exchange. Este aviso no opera por vos.',
    `<code>${escapeHtml(plan.rulesVersion)}</code>`,
  ];
  return {
    text: lines.join('\n'),
    buttons: [
      [
        { text: plan.side === 'long' ? '✅ Entré long' : '✅ Entré short', data: callbackData(plan.side, id) },
        { text: '🚫 No opero', data: callbackData('none', id) },
      ],
    ],
  };
}

/** Aviso de SALIDA de una posición abierta (el cierre rompió el canal de salida). */
export function formatExitAlert(symbol: string, entrySignalId: string, side: 'long' | 'short', exit: TrendExit): Alert {
  const id = entrySignalId; // "Cerré" cierra la posición que abrió ESA señal de entrada
  return {
    text: [`<b>🔔 SALIDA ${side === 'long' ? 'LONG' : 'SHORT'} ${escapeHtml(base(symbol))}</b>`, escapeHtml(exit.reason), '', 'Si seguís adentro, es la señal de cerrar.'].join('\n'),
    buttons: [[{ text: '✅ Cerré', data: callbackData('closed', id) }]],
  };
}
