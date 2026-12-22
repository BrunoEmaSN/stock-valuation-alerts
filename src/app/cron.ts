/**
 * Crons del Worker (los mismos textos que `[triggers] crons` en wrangler.toml; Cloudflare los compara carácter a
 * carácter y en UTC; en sus crons 1 = domingo, por eso los días van con nombre).
 * - CRON_DIARIO: respaldo de §12.3. El cron de GitHub llega con horas de atraso o no llega; el Worker lanza el workflow
 *   `diario` en hora. Si el de GitHub llega después, el workflow ve el día ya procesado y no hace nada.
 * - CRON_BOTONES: vencimiento de los botones "Ver detalle" (§6.6).
 */
export const CRON_DIARIO = '17,47 11 * * mon-fri';
export const CRON_BOTONES = '0 16-18 * * *';

export type CronJob = 'diario' | 'botones' | 'desconocido';

export interface CronDeps {
  dispatchDiario: () => Promise<void>;
  expireButtons: () => Promise<void>;
}

/** Corre la tarea del cron que disparó. Un cron que no es ninguno de los dos no hace nada (y se informa). */
export async function runCron(cron: string, d: CronDeps): Promise<CronJob> {
  if (cron === CRON_DIARIO) {
    await d.dispatchDiario();
    return 'diario';
  }
  if (cron === CRON_BOTONES) {
    await d.expireButtons();
    return 'botones';
  }
  return 'desconocido';
}
