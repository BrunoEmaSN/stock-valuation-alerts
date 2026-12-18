/**
 * Equipo directivo del informe (spec §6.7): baja el listado de presentaciones de la SEC, los formularios 4 del período y
 * los 8-K, y la trayectoria escrita por IA (o reutiliza la del informe anterior). Si una parte falla, las otras salen
 * igual y la que falló dice por qué. Los motivos no llevan claves (los errores de los adaptadores no las incluyen).
 */
import type { ReportConfig } from '../core/config';
import { insiderWindow, profileIsFresh, type CurrentReport, type InsiderFiling, type LeadershipProfile, type Part, type PeopleData } from '../core/insiders';
import type { ProfilePort } from '../ports/ai';
import type { FilingsPort } from '../ports/sources';

export interface PeopleInput {
  ticker: string;
  name: string;
  cik: string;
  asOf: string;
  /** trayectoria del informe anterior (se reutiliza si es reciente) */
  previousProfile?: LeadershipProfile;
}

export interface PeopleDeps {
  filings: FilingsPort;
  /** sin GROQ_API_KEY no hay trayectoria */
  profiler?: ProfilePort;
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const fail = <T>(r: string): Part<T> => ({ ok: false, reason: r });

export async function gatherPeople(input: PeopleInput, deps: PeopleDeps, cfg: ReportConfig): Promise<PeopleData> {
  const { from, to } = insiderWindow(input.asOf, cfg);
  let insiders: Part<InsiderFiling[]>;
  let reports: Part<CurrentReport[]>;
  try {
    const list = await deps.filings.list(input.cik);
    if (list.coversFrom > from) {
      const r = `el listado de la SEC cubre solo desde el ${list.coversFrom} (más de 1000 presentaciones en el período)`;
      insiders = fail(r);
      reports = fail(r);
    } else {
      const inWindow = list.filings.filter((f) => f.filed >= from && f.filed < to);
      reports = { ok: true, value: inWindow.filter((f) => f.form === '8-K').map((f) => ({ filed: f.filed, items: f.items, url: deps.filings.documentUrl(input.cik, f) })) };
      const refs = inWindow.filter((f) => f.form === '4');
      if (refs.length > cfg.insiderMaxFilings) insiders = fail(`${refs.length} formularios 4 en el período (tope ${cfg.insiderMaxFilings}): no se bajaron`);
      else {
        try {
          const out: InsiderFiling[] = [];
          // uno por uno: el adaptador respeta el límite de pedidos de la SEC
          for (const ref of refs) out.push(await deps.filings.insiderFiling(input.cik, ref));
          insiders = { ok: true, value: out };
        } catch (e) {
          insiders = fail(reason(e));
        }
      }
    }
  } catch (e) {
    insiders = fail(reason(e));
    reports = fail(reason(e));
  }

  let profile: Part<LeadershipProfile>;
  if (profileIsFresh(input.previousProfile, input.asOf, cfg)) profile = { ok: true, value: input.previousProfile };
  else if (!deps.profiler) profile = fail('sin clave de Groq (GROQ_API_KEY)');
  else {
    try {
      profile = { ok: true, value: await deps.profiler.leadership({ ticker: input.ticker, name: input.name }, input.asOf) };
    } catch (e) {
      profile = fail(reason(e));
    }
  }
  return { insiders, reports, profile };
}
