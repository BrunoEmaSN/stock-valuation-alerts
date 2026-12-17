/** Lo que Bruno decidió hacer con un aviso. */
export type Decision = 'long' | 'short' | 'none' | 'closed';

export interface NewSignal {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  candleT: number;
  entry: number;
  stop: number;
  /** 1R en precio */
  r: number;
  rulesVersion: string;
  createdAt: number;
}

export interface SignalRecord extends NewSignal {
  /** undefined = el aviso todavía no salió */
  notifiedAt?: number;
  /** long / short = entró; none = no opera. undefined = sin respuesta */
  decision?: 'long' | 'short' | 'none';
  decidedAt?: number;
  closedAt?: number;
  /** vela diaria del último aviso de salida enviado (para no repetirlo) */
  exitNotifiedT?: number;
}

export interface StateStatus {
  paused: boolean;
  /** señales sobre las que ya respondiste algo */
  decisions: number;
  /** posiciones que dijiste que abriste y todavía no cerraste */
  openPositions: number;
  lastSignalId?: string;
  lastDecision?: Decision;
  /** vela diaria de la última corrida completa del cron */
  lastDailyT?: number;
}

/**
 * Estado persistente del bot. Implementaciones: D1 (producción) y memoria (pruebas); las dos pasan los mismos tests
 * de contrato (`test/state.contract.test.ts`).
 */
export interface StatePort {
  isPaused(): Promise<boolean>;
  setPaused(paused: boolean, now: number): Promise<void>;

  /** Guarda la señal si el id no existía. Devuelve true si es nueva (idempotente ante reintentos del cron). */
  insertSignal(s: NewSignal): Promise<boolean>;
  getSignal(id: string): Promise<SignalRecord | undefined>;
  markNotified(id: string, now: number): Promise<void>;
  /** Señal más reciente del símbolo con vela ANTERIOR a `beforeT` (para saber si la tendencia anterior sigue viva). */
  latestSignalBefore(symbol: string, beforeT: number): Promise<SignalRecord | undefined>;
  /** Señales sin aviso enviado (reintentos y limpieza de vencidas). */
  pendingNotifications(): Promise<SignalRecord[]>;
  /** Posiciones que el usuario dijo abrir (long/short) y no cerró. */
  openPositions(): Promise<SignalRecord[]>;
  markExitNotified(id: string, candleT: number): Promise<void>;

  /** Registra la decisión. `unknown` si la señal no existe. `previous` = lo que había antes (idempotencia ante doble toque). */
  recordDecision(signalId: string, decision: Decision, now: number): Promise<{ previous?: Decision; unknown?: boolean }>;
  status(): Promise<StateStatus>;

  getMeta(key: string): Promise<string | undefined>;
  setMeta(key: string, value: string): Promise<void>;
}
