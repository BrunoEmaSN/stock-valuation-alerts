import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GithubWorkflow } from '../src/adapters/github';
import { CRON_BOTONES, CRON_DIARIO, runCron } from '../src/app/cron';
import { runModeFromEnv } from '../src/app/daily';
import { ProviderError } from '../src/ports/errors';

const root = join(import.meta.dirname, '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');

function deps() {
  const calls: string[] = [];
  return {
    calls,
    d: {
      dispatchDiario: async () => void calls.push('diario'),
      expireButtons: async () => void calls.push('botones'),
    },
  };
}

describe('crons del Worker (respaldo del cron de GitHub, spec §12.3)', () => {
  it('cada cron corre solo su tarea', async () => {
    const a = deps();
    expect(await runCron(CRON_DIARIO, a.d)).toBe('diario');
    expect(a.calls).toEqual(['diario']);
    const b = deps();
    expect(await runCron(CRON_BOTONES, b.d)).toBe('botones');
    expect(b.calls).toEqual(['botones']);
  });

  it('un cron desconocido no hace nada (ni con espacios de más)', async () => {
    const { calls, d } = deps();
    expect(await runCron('* * * * *', d)).toBe('desconocido');
    expect(await runCron(` ${CRON_DIARIO}`, d)).toBe('desconocido');
    expect(calls).toEqual([]);
  });

  it('el error de GitHub se propaga (la corrida del cron figura como fallida)', async () => {
    const d = { dispatchDiario: async () => Promise.reject(new ProviderError('github', 'http', 'HTTP 401', 401)), expireButtons: async () => undefined };
    await expect(runCron(CRON_DIARIO, d)).rejects.toMatchObject({ kind: 'http', status: 401 });
  });

  it('wrangler.toml declara exactamente los dos crons, con el mismo texto', () => {
    const m = /^crons\s*=\s*(\[.*\])\s*$/m.exec(read('wrangler.toml'));
    expect(m).not.toBeNull();
    expect((JSON.parse(m?.[1] ?? '[]') as string[]).sort()).toEqual([CRON_BOTONES, CRON_DIARIO].sort());
  });

  it('el cron diario: 08:17 y 08:47 de Argentina, de lunes a viernes con nombre (en Cloudflare 1 = domingo)', () => {
    expect(CRON_DIARIO).toBe('17,47 11 * * mon-fri');
    // mismo horario que el cron de GitHub (que usa 1-5 = lunes a viernes)
    expect(read('.github/workflows/diario.yml')).toContain("cron: '17,47 11 * * 1-5'");
  });

  it('el workflow diario acepta la entrada `programada` y se la pasa al script', () => {
    const yml = read('.github/workflows/diario.yml');
    expect(yml).toMatch(/workflow_dispatch:\s*\n(\s+#.*\n)*\s+inputs:\s*\n\s+programada:/);
    expect(yml).toContain('DAILY_PROGRAMADA: ${{ inputs.programada }}');
  });
});

describe('modo de la corrida diaria según el evento', () => {
  it('cron de GitHub y respaldo del Worker: programada; a mano: manual', () => {
    expect(runModeFromEnv('schedule', undefined)).toBe('scheduled');
    expect(runModeFromEnv('schedule', '')).toBe('scheduled');
    expect(runModeFromEnv('workflow_dispatch', 'true')).toBe('scheduled');
    expect(runModeFromEnv('workflow_dispatch', 'false')).toBe('manual');
    expect(runModeFromEnv('workflow_dispatch', '')).toBe('manual');
    expect(runModeFromEnv('workflow_dispatch', undefined)).toBe('manual');
    // local (npm run daily sin GitHub): como el cron
    expect(runModeFromEnv(undefined, undefined)).toBe('scheduled');
  });
});

describe('lanzar el workflow diario (adaptador de GitHub)', () => {
  it('POST a diario.yml en main con programada=true', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const gh = new GithubWorkflow({ repo: 'o/r', token: 'tok', fetchFn: async (url, init) => (calls.push({ url, init: init ?? {} }), new Response(null, { status: 204 })) });
    await gh.dispatchDiario();
    expect(calls[0]?.url).toBe('https://api.github.com/repos/o/r/actions/workflows/diario.yml/dispatches');
    expect(calls[0]?.init.method).toBe('POST');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ ref: 'main', inputs: { programada: 'true' } });
  });

  it('errores clasificados y sin el token', async () => {
    const gh = (status: number) => new GithubWorkflow({ repo: 'o/r', token: 'SECRETO', fetchFn: async () => new Response('x', { status }) });
    await expect(gh(403).dispatchDiario()).rejects.toMatchObject({ kind: 'http', status: 403 });
    await expect(gh(429).dispatchDiario()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(String(await gh(404).dispatchDiario().catch((e: Error) => e))).not.toContain('SECRETO');
  });
});
