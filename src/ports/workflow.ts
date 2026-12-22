/** Lanzar workflows de GitHub Actions: `informe` (spec §6.7) y `diario` (respaldo del cron, spec §12.3). */
export interface WorkflowPort {
  /** `pedido` = ticker cifrado; error clasificado (`ProviderError`) si GitHub no lo acepta */
  dispatchInforme(pedido: string): Promise<void>;
  /** corrida diaria en modo programado (no "a mano"); error clasificado si GitHub no lo acepta */
  dispatchDiario(): Promise<void>;
}
