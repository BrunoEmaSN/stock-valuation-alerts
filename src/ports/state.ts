/** Lo que Bruno decidió hacer con un aviso. */
export type Decision = 'long' | 'short' | 'none' | 'closed';

export interface StateStatus {
  paused: boolean;
  decisions: number;
  lastSignalId?: string;
  lastDecision?: Decision;
}

/** Estado persistente del bot. La implementación real (D1) llega en la fase 6; el núcleo de Telegram solo conoce este contrato. */
export interface StatePort {
  isPaused(): Promise<boolean>;
  setPaused(paused: boolean, now: number): Promise<void>;
  /** Registra la decisión sobre una señal. Devuelve la anterior si ya había una (idempotencia ante doble toque). */
  recordDecision(signalId: string, decision: Decision, now: number): Promise<{ previous?: Decision }>;
  status(): Promise<StateStatus>;
}
