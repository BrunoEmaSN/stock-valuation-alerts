import type { RulesConfig } from '../config';
import type { Candle, Side } from '../types';
import { breaksAdverse } from './channel';

export interface TrackedSignal {
  side: Side;
  /** apertura de la vela diaria cuyo cierre dio la señal */
  candleT: number;
  stop: number;
}

export type EpisodeEnd = 'stop' | 'exit' | 'sin-datos';

/**
 * ¿Terminó la tendencia que originó esta señal? Sirve para no repetir el aviso de entrada del mismo símbolo mientras
 * dura la misma tendencia (el backtest tampoco reentra con una posición abierta).
 * Termina cuando una vela POSTERIOR toca el stop (mismo criterio que el backtest: gana el stop si en la misma vela
 * también rompe el canal de salida) o cierra rompiendo el canal de salida. Long y short comparten la lógica.
 * Si la señal quedó fuera de la ventana de velas, no se puede saber: se considera terminada ('sin-datos').
 */
export function episodeEnd(candles: readonly Candle[], s: TrackedSignal, cfg: RulesConfig): EpisodeEnd | undefined {
  const idx = candles.findIndex((c) => c.t === s.candleT);
  if (idx < 0) return 'sin-datos';
  for (let i = idx + 1; i < candles.length; i++) {
    const c = candles[i] as Candle;
    if (s.side === 'long' ? c.l <= s.stop : c.h >= s.stop) return 'stop';
    if (breaksAdverse(candles, i, cfg.trend.exitPeriod, s.side)) return 'exit';
  }
  return undefined;
}
