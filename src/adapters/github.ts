/**
 * GitHub Actions: lanza los workflows `informe` y `diario` (workflow_dispatch). Token de grano fino con permiso SOLO de Actions
 * (lectura y escritura) en este repo. Nunca se loguea ni va en un error.
 */
import { ProviderError } from '../ports/errors';
import type { WorkflowPort } from '../ports/workflow';
import type { FetchFn } from './http';

export interface GithubOpts {
  /** "dueño/repo" */
  repo: string;
  token: string;
  /** rama desde la que corre el workflow */
  ref?: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

export class GithubWorkflow implements WorkflowPort {
  constructor(private readonly opts: GithubOpts) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(opts.repo)) throw new ProviderError('github', 'unsupported', 'GITHUB_REPO tiene que ser "dueño/repo"');
    if (!opts.token.trim()) throw new ProviderError('github', 'unsupported', 'falta GITHUB_DISPATCH_TOKEN');
  }

  dispatchInforme(pedido: string): Promise<void> {
    return this.dispatch('informe.yml', { pedido });
  }

  /** `programada: true`: el workflow corre como el cron (no manda el resumen completo de una corrida a mano) */
  dispatchDiario(): Promise<void> {
    return this.dispatch('diario.yml', { programada: 'true' });
  }

  private async dispatch(workflow: string, inputs: Record<string, string>): Promise<void> {
    const fetchFn: FetchFn = this.opts.fetchFn ?? ((u, i) => fetch(u, i));
    const url = `https://api.github.com/repos/${this.opts.repo}/actions/workflows/${workflow}/dispatches`;
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.opts.token.trim()}`,
          'x-github-api-version': '2022-11-28',
          'content-type': 'application/json',
          // la API de GitHub rechaza pedidos sin User-Agent
          'user-agent': 'stock-valuation-alerts',
        },
        body: JSON.stringify({ ref: this.opts.ref ?? 'main', inputs }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8000),
      });
    } catch {
      throw new ProviderError('github', 'network', 'sin respuesta de la API de GitHub');
    }
    // 204 = aceptado (sin cuerpo)
    if (res.status === 204 || res.status === 200) return;
    if (res.status === 429) throw new ProviderError('github', 'rate_limited', `HTTP ${res.status}`, res.status);
    throw new ProviderError('github', 'http', `HTTP ${res.status}`, res.status);
  }
}
