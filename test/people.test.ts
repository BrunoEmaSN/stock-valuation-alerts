import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readProfiles } from '../src/adapters/state/files';
import { gatherPeople } from '../src/app/people';
import { REPORT_CONFIG } from '../src/core/config';
import type { InsiderFiling, LeadershipProfile } from '../src/core/insiders';
import type { ProfilePort } from '../src/ports/ai';
import { ProviderError } from '../src/ports/errors';
import type { FilingRef, FilingsPort } from '../src/ports/sources';

const AS_OF = '2026-12-16';
const ref = (filed: string, form: string, items: string[] = []): FilingRef => ({ accession: `0000000001-26-${filed.replace(/-/g, '').slice(2)}`, filed, form, items, primaryDocument: 'doc.htm' });
const LIST = [ref('2026-12-15', '4'), ref('2026-11-05', '8-K', ['5.02']), ref('2026-10-01', '4'), ref('2026-03-01', '10-Q'), ref('2025-12-01', '4'), ref(AS_OF, '4')];
const PROFILE: LeadershipProfile = { generated: '2026-12-16', model: 'm', text: '- Ana es CEO.', sources: [{ title: 'x', url: 'https://x.example' }] };

function filings(over: Partial<FilingsPort> & { coversFrom?: string; refs?: FilingRef[] } = {}) {
  const { coversFrom, refs, ...methods } = over;
  const fetched: string[] = [];
  const port: FilingsPort = {
    name: 'sec',
    list: async () => ({ filings: refs ?? LIST, coversFrom: coversFrom ?? '0000-01-01' }),
    insiderFiling: async (_cik, r) => {
      fetched.push(r.filed);
      return { accession: r.accession, filed: r.filed, ownerCik: '1', ownerName: 'Ana', title: 'CEO', plan10b5: false, transactions: [] } satisfies InsiderFiling;
    },
    documentUrl: (cik, r) => `https://www.sec.gov/${cik}/${r.accession}`,
    ...methods,
  };
  return { port, fetched };
}
const profiler = (impl?: () => Promise<LeadershipProfile>) => {
  const calls: string[] = [];
  const p: ProfilePort = { name: 'groq', leadership: async (c) => (calls.push(c.ticker), impl ? impl() : PROFILE) };
  return { p, calls };
};
const input = { ticker: 'TEST', name: 'Empresa', cik: '1', asOf: AS_OF };

describe('equipo directivo: orquestación (§6.7)', () => {
  it('baja solo los formularios 4 del período (sin el del día del informe ni los de hace más de un año) y lista los 8-K', async () => {
    const f = filings();
    const g = profiler();
    const d = await gatherPeople(input, { filings: f.port, profiler: g.p }, REPORT_CONFIG);
    expect(f.fetched).toEqual(['2026-12-15', '2026-10-01']);
    expect(d.insiders.ok && d.insiders.value.length).toBe(2);
    expect(d.reports).toEqual({ ok: true, value: [{ filed: '2026-11-05', items: ['5.02'], url: 'https://www.sec.gov/1/0000000001-26-261105' }] });
    expect(d.profile).toEqual({ ok: true, value: PROFILE });
    expect(g.calls).toEqual(['TEST']);
  });

  it('trayectoria reciente del informe anterior: se reutiliza sin llamar a la IA; vieja: se pide de nuevo', async () => {
    const g = profiler();
    const fresh = await gatherPeople({ ...input, previousProfile: { ...PROFILE, generated: '2026-11-01' } }, { filings: filings().port, profiler: g.p }, REPORT_CONFIG);
    expect(fresh.profile.ok && fresh.profile.value.generated).toBe('2026-11-01');
    expect(g.calls).toEqual([]);
    await gatherPeople({ ...input, previousProfile: { ...PROFILE, generated: '2026-01-01' } }, { filings: filings().port, profiler: g.p }, REPORT_CONFIG);
    expect(g.calls).toEqual(['TEST']);
  });

  it('cada parte falla por separado, con su motivo', async () => {
    const down = filings({ list: async () => Promise.reject(new ProviderError('sec', 'network', 'sin respuesta')) });
    const a = await gatherPeople(input, { filings: down.port }, REPORT_CONFIG);
    expect(a.insiders).toEqual({ ok: false, reason: '[sec] network: sin respuesta' });
    expect(a.reports.ok).toBe(false);
    expect(a.profile).toEqual({ ok: false, reason: 'sin clave de Groq (GROQ_API_KEY)' });

    const one = filings({ insiderFiling: async () => Promise.reject(new ProviderError('sec', 'parse', 'formulario 4 raro')) });
    const g = profiler(async () => Promise.reject(new ProviderError('groq', 'rate_limited', 'HTTP 429', 429)));
    const b = await gatherPeople(input, { filings: one.port, profiler: g.p }, REPORT_CONFIG);
    expect(b.insiders).toEqual({ ok: false, reason: '[sec] parse: formulario 4 raro' });
    expect(b.reports.ok).toBe(true);
    expect(b.profile).toEqual({ ok: false, reason: '[groq] rate_limited: HTTP 429' });
  });

  it('demasiados formularios: error explícito sin bajarlos (no se recorta)', async () => {
    const many = Array.from({ length: REPORT_CONFIG.insiderMaxFilings + 1 }, (_, i) => ref('2026-06-01', '4', [String(i)]));
    const f = filings({ refs: many });
    const d = await gatherPeople(input, { filings: f.port }, REPORT_CONFIG);
    expect(d.insiders).toEqual({ ok: false, reason: `${REPORT_CONFIG.insiderMaxFilings + 1} formularios 4 en el período (tope ${REPORT_CONFIG.insiderMaxFilings}): no se bajaron` });
    expect(f.fetched).toEqual([]);
  });

  it('listado que no cubre el año entero: lo dice (no muestra datos parciales)', async () => {
    const d = await gatherPeople(input, { filings: filings({ coversFrom: '2026-06-01' }).port }, REPORT_CONFIG);
    expect(d.insiders.ok).toBe(false);
    expect(d.reports).toEqual({ ok: false, reason: 'el listado de la SEC cubre solo desde el 2026-06-01 (más de 1000 presentaciones en el período)' });
  });
});

describe('trayectorias guardadas (para reutilizar)', () => {
  it('lee las de los informes válidos; ignora rotos, sin trayectoria o con nombre raro', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'perfiles-'));
    await writeFile(join(dir, 'MSFT.json'), JSON.stringify({ v: 4, people: { profile: { ok: true, value: PROFILE } } }));
    await writeFile(join(dir, 'AAPL.json'), JSON.stringify({ v: 4, people: { profile: { ok: false, reason: 'x' } } }));
    await writeFile(join(dir, 'NVDA.json'), '{roto');
    await writeFile(join(dir, 'KO.json'), JSON.stringify({ v: 3 }));
    await writeFile(join(dir, 'PEP.json'), JSON.stringify({ people: { profile: { ok: true, value: { ...PROFILE, sources: [{ title: 'x', url: 'javascript:alert(1)' }] } } } }));
    await writeFile(join(dir, 'raro.json'), JSON.stringify({ people: { profile: { ok: true, value: PROFILE } } }));
    expect(await readProfiles(dir)).toEqual({ MSFT: PROFILE });
    expect(await readProfiles(join(dir, 'no-existe'))).toEqual({});
  });
});
