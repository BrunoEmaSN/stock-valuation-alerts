import { z } from 'zod';
import type { Fact, FactsByTag } from '../../core/valuation/facts';
import { ProviderError } from '../../ports/market';
import { getJson, type HttpOpts } from '../market/http';

const NAME = 'sec';

const factSchema = z.object({
  start: z.string().optional(),
  end: z.string(),
  val: z.number(),
  form: z.string().optional(),
  filed: z.string().optional(),
});
const companyFacts = z.object({
  cik: z.union([z.number(), z.string()]),
  entityName: z.string(),
  facts: z.record(z.string(), z.record(z.string(), z.object({ units: z.record(z.string(), z.array(factSchema)) }))),
});

/** Unidades que se aceptan. Solo dólares: los balances en pesos (u otras monedas) no se mezclan con precios en dólares. */
const UNITS = ['USD', 'USD/shares', 'shares'] as const;
const NAMESPACES = ['us-gaap', 'ifrs-full', 'dei'] as const;

/**
 * Convierte la respuesta de `companyfacts` en `concepto -> hechos` (us-gaap, ifrs-full y dei juntos). Si un concepto tiene
 * valores en varias unidades, se queda con la primera de `UNITS` que exista (p. ej. YPF informa en pesos Y en dólares).
 */
export function parseCompanyFacts(json: unknown): { name: string; facts: FactsByTag } {
  const r = companyFacts.safeParse(json);
  if (!r.success) throw new ProviderError(NAME, 'parse', 'companyfacts: forma de respuesta inesperada');
  const out: Record<string, Fact[]> = {};
  for (const ns of NAMESPACES) {
    const concepts = r.data.facts[ns];
    if (!concepts) continue;
    for (const [tag, c] of Object.entries(concepts)) {
      const unit = UNITS.find((u) => c.units[u] !== undefined);
      if (!unit || out[tag]) continue;
      out[tag] = (c.units[unit] ?? []).map((f) => ({
        ...(f.start !== undefined ? { start: f.start } : {}),
        end: f.end,
        val: f.val,
        form: f.form ?? '',
        filed: f.filed ?? '',
      }));
    }
  }
  return { name: r.data.entityName, facts: out };
}

export interface SecOpts extends HttpOpts {
  /** User-Agent con nombre y email de contacto: la SEC lo exige y bloquea los pedidos anónimos */
  userAgent: string;
  baseUrl?: string;
}

/** Baja todos los datos XBRL de una empresa (pesa varios MB: NO usar dentro del Worker gratuito, 10 ms de CPU). */
export async function fetchCompanyFacts(cik: string, opts: SecOpts): Promise<{ name: string; facts: FactsByTag }> {
  if (!/^\d{1,10}$/.test(cik)) throw new ProviderError(NAME, 'unsupported', `CIK inválido: ${cik}`);
  if (!/@/.test(opts.userAgent)) throw new ProviderError(NAME, 'unsupported', 'SEC_USER_AGENT debe incluir un email de contacto (lo exige la SEC)');
  const base = opts.baseUrl ?? 'https://data.sec.gov';
  const url = `${base}/api/xbrl/companyfacts/CIK${cik.padStart(10, '0')}.json`;
  const json = await getJson(NAME, url, { timeoutMs: 30_000, ...opts, headers: { 'user-agent': opts.userAgent, ...opts.headers } });
  return parseCompanyFacts(json);
}
