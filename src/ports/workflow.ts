/** Lanzar el workflow `informe` de GitHub Actions (spec §6.7). */
export interface WorkflowPort {
  /** `pedido` = ticker cifrado; error clasificado (`ProviderError`) si GitHub no lo acepta */
  dispatchInforme(pedido: string): Promise<void>;
}
