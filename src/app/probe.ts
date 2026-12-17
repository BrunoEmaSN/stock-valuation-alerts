import type { Tf } from '../core/types';
import { escapeHtml } from '../adapters/notify/telegram';
import { ProviderError, type MarketDataPort } from '../ports/market';

export interface ProbeResult {
  provider: string;
  tf: Tf;
  ok: boolean;
  ms: number;
  count?: number;
  lastT?: number;
  lastClose?: number;
  errorKind?: string;
  status?: number;
  detail?: string;
}

export interface ProbeMeta {
  trigger: 'cron' | 'http';
  now: number;
  colo?: string;
  loc?: string;
}

const PROBES: Array<{ tf: Tf; limit: number }> = [
  { tf: '15m', limit: 50 },
  { tf: '1d', limit: 5 },
];

export async function probeProviders(
  providers: MarketDataPort[],
  symbol: string,
  now: number,
): Promise<ProbeResult[]> {
  const jobs = providers.flatMap((p) =>
    PROBES.map(async ({ tf, limit }): Promise<ProbeResult> => {
      const started = Date.now();
      try {
        const candles = await p.getCandles(symbol, tf, limit, now);
        const last = candles[candles.length - 1];
        return {
          provider: p.name,
          tf,
          ok: candles.length > 0,
          ms: Date.now() - started,
          count: candles.length,
          lastT: last?.t,
          lastClose: last?.c,
          ...(candles.length === 0 ? { errorKind: 'empty', detail: 'sin velas cerradas' } : {}),
        };
      } catch (e) {
        const pe = e instanceof ProviderError ? e : undefined;
        return {
          provider: p.name,
          tf,
          ok: false,
          ms: Date.now() - started,
          errorKind: pe?.kind ?? 'network',
          status: pe?.status,
          detail: pe ? pe.message : e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );
  return Promise.all(jobs);
}

/** Best-effort: /cdn-cgi/trace dice desde qué datacenter (colo) sale el Worker. */
export async function fetchTrace(fetchFn: typeof fetch = (u, i) => fetch(u, i)): Promise<{ colo?: string; loc?: string }> {
  try {
    const res = await fetchFn('https://www.cloudflare.com/cdn-cgi/trace', {
      signal: AbortSignal.timeout(3000),
    });
    const text = await res.text();
    const get = (k: string) => new RegExp(`^${k}=(.+)$`, 'm').exec(text)?.[1]?.trim();
    return { colo: get('colo'), loc: get('loc') };
  } catch {
    return {};
  }
}

function hhmm(t: number): string {
  return new Date(t).toISOString().slice(11, 16) + 'Z';
}

export function formatProbe(results: ProbeResult[], meta: ProbeMeta): string {
  const where = [meta.colo ? `colo ${meta.colo}` : undefined, meta.loc ? `loc ${meta.loc}` : undefined]
    .filter(Boolean)
    .join(' · ');
  const lines = [
    `<b>Probe de proveedores</b> (${meta.trigger})${where ? ` · ${escapeHtml(where)}` : ''}`,
    `<i>${new Date(meta.now).toISOString().slice(0, 16).replace('T', ' ')}Z</i>`,
    '',
  ];
  for (const r of results) {
    if (r.ok) {
      lines.push(
        `✅ <b>${escapeHtml(r.provider)}</b> ${r.tf}: ${r.count} velas · última ${r.lastT ? hhmm(r.lastT) : '?'} · close ${r.lastClose} · ${r.ms} ms`,
      );
    } else {
      const st = r.status ? ` (HTTP ${r.status})` : '';
      lines.push(
        `❌ <b>${escapeHtml(r.provider)}</b> ${r.tf}: ${escapeHtml(r.errorKind ?? 'error')}${st} · ${r.ms} ms`,
      );
    }
  }
  const providers = [...new Set(results.map((r) => r.provider))];
  const fullyOk = providers.filter((p) => results.filter((r) => r.provider === p).every((r) => r.ok));
  lines.push('', fullyOk.length ? `Operativos: ${escapeHtml(fullyOk.join(', '))}` : '⚠️ Ningún proveedor responde bien desde este Worker');
  return lines.join('\n');
}
