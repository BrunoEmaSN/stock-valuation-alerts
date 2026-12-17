import { escapeHtml } from '../adapters/notify/telegram';
import { valuationVersion, type ValuationConfig } from '../core/config';
import { evaluate, type Evaluation, type Verdict } from '../core/valuation/evaluate';
import type { NotifierPort } from '../ports/notify';
import { snapshotsPayload, type ValuationStorePort } from '../ports/valuation';
import { isAuthorized } from './auth';

/** De dónde salen los precios (en el Worker: Yahoo). Separado para poder probarlo sin red. */
export interface QuoteSource {
  price(ticker: string): Promise<number>;
  /** rendimiento del bono de EE.UU. a 10 años, en fracción */
  tenYear(): Promise<number>;
}

export interface ValuationDeps {
  store: ValuationStorePort;
  notifier: NotifierPort;
  quotes: QuoteSource;
  cfg: ValuationConfig;
  now: number;
  /** último reintento del día: si algún precio sigue fallando, igual se da el día por hecho */
  lastAttempt: boolean;
  /** manda el resumen completo aunque ya se haya corrido hoy (endpoint manual) */
  forceSummary?: boolean;
}

export interface ValuationResult {
  skipped: boolean;
  evaluated: number;
  changes: number;
  failed: string[];
  sent: 'none' | 'changes' | 'summary';
  evaluations: Evaluation[];
}

const DAY = 86_400_000;
const META_DAY = 'valuation:lastDay';
const META_WEEK = 'valuation:lastWeeklyDay';

const ICON: Record<Verdict, string> = { barata: '🟢', normal: '⚪', cara: '🔴', sin_datos: '❔' };
const LABEL: Record<Verdict, string> = { barata: 'BARATA', normal: 'normal', cara: 'CARA', sin_datos: 'sin datos' };

const x1 = (v: number | null): string => (v === null ? 'n/d' : v.toFixed(1));
const pc = (v: number | null): string => (v === null ? 'n/d' : `${(v * 100).toFixed(1)} %`);

/** Una acción en el mensaje: categoría, múltiplo vs. historia, crecimiento implícito y alertas. */
export function formatEvaluation(e: Evaluation, withFlags = true): string {
  const label = e.primary === 'pe' ? 'P/E' : 'EV/EBITDA';
  const head = `${ICON[e.verdict]} <b>${escapeHtml(e.ticker)}</b> ${escapeHtml(e.name)} · USD ${e.price.toFixed(2)} · <b>${LABEL[e.verdict]}</b>`;
  const lines = [head];
  if (e.verdict === 'sin_datos') lines.push(`   ${escapeHtml(e.reason ?? '')}`);
  else lines.push(`   ${label} ${x1(e.current)} (mediana histórica ${x1(e.median)}; más barato que el ${Math.round((1 - (e.percentile ?? 0)) * 100)} % de sus ${e.historyN} cierres de ejercicio)`);
  const m = e.multiples;
  lines.push(`   P/E ${x1(m.pe)} · EV/EBITDA ${x1(m.evEbitda)} · flujo libre ${pc(m.fcfYield)}${e.impliedGrowth !== null ? ` · crecimiento implícito ${pc(e.impliedGrowth)}/año` : ''}`);
  if (withFlags) for (const f of e.flags) lines.push(`   ⚠️ ${escapeHtml(f)}`);
  return lines.join('\n');
}

const FOOTER = 'Tablero, no señal de compra: la valuación predice algo a 10 años y casi nada a uno.';

export function formatSummary(evals: readonly Evaluation[], failed: readonly string[], riskFree: number | null, cfg: ValuationConfig): string {
  const order: Verdict[] = ['barata', 'normal', 'cara', 'sin_datos'];
  const sorted = [...evals].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict) || (a.ticker < b.ticker ? -1 : 1));
  return [
    '<b>📊 Valuación de acciones · resumen</b>',
    `Bono EE.UU. 10 años: ${pc(riskFree)}`,
    '',
    ...sorted.map((e) => formatEvaluation(e)),
    ...(failed.length ? ['', `Sin precio hoy: ${failed.map(escapeHtml).join(', ')}`] : []),
    '',
    `<i>${FOOTER}</i> <code>${valuationVersion(cfg)}</code>`,
  ].join('\n');
}

export function formatChanges(changes: readonly { e: Evaluation; from: Verdict | undefined }[]): string {
  return [
    '<b>📊 Valuación: cambio de categoría</b>',
    '',
    ...changes.map(({ e, from }) => `${from ? `${LABEL[from]} → ` : ''}${formatEvaluation(e)}`),
    '',
    `<i>${FOOTER}</i>`,
  ].join('\n');
}

/** Tamaño máximo del cuerpo que se acepta al subir fichas (25 fichas ocupan ~50 KB). */
export const MAX_UPLOAD_BYTES = 256 * 1024;

/**
 * POST /valuation/snapshots: recibe las fichas que arma GitHub Actions. Exige `Authorization: Bearer <VALUATION_TOKEN>`
 * (comparación en tiempo constante), valida todo con zod y reemplaza las fichas guardadas.
 */
export async function handleSnapshotUpload(request: Request, deps: { token: string | undefined; store: ValuationStorePort; now: number }): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!(await isAuthorized(request, deps.token))) return new Response('Unauthorized', { status: 401 });
  const len = Number(request.headers.get('content-length') ?? '0');
  if (len > MAX_UPLOAD_BYTES) return new Response('Payload Too Large', { status: 413 });
  const text = await request.text();
  if (text.length > MAX_UPLOAD_BYTES) return new Response('Payload Too Large', { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Response.json({ ok: false, error: 'el cuerpo no es JSON' }, { status: 400 });
  }
  const parsed = snapshotsPayload.safeParse(json);
  if (!parsed.success) {
    return Response.json({ ok: false, error: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) }, { status: 400 });
  }
  const tickers = parsed.data.map((s) => s.ticker);
  if (new Set(tickers).size !== tickers.length) return Response.json({ ok: false, error: 'tickers repetidos' }, { status: 400 });
  await deps.store.replaceSnapshots(parsed.data, deps.now);
  return Response.json({ ok: true, count: tickers.length, tickers });
}

/**
 * Evaluación diaria de las acciones (corre en el mismo cron que la tendencia). Idempotente por día UTC:
 * - avisa solo las acciones que CAMBIAN de categoría; los lunes (UTC) y la primera vez manda el resumen completo;
 * - si falla el precio de alguna, no da el día por hecho (el reintento la vuelve a probar) salvo en el último intento;
 * - primero manda el mensaje y después guarda las categorías: si Telegram falla, el reintento vuelve a avisar.
 */
export async function runValuation(d: ValuationDeps): Promise<ValuationResult> {
  const day = Math.floor(d.now / DAY);
  const empty: ValuationResult = { skipped: true, evaluated: 0, changes: 0, failed: [], sent: 'none', evaluations: [] };
  if (!d.forceSummary && (await d.store.getMeta(META_DAY)) === String(day)) return empty;
  const snaps = await d.store.listSnapshots();
  if (snaps.length === 0) return { ...empty, skipped: false };

  const [rf, ...prices] = await Promise.allSettled([d.quotes.tenYear(), ...snaps.map((s) => d.quotes.price(s.ticker))]);
  const riskFree = rf?.status === 'fulfilled' ? rf.value : null;
  const previous = await d.store.verdicts();
  const firstRun = previous.size === 0;

  const evaluations: Evaluation[] = [];
  const failed: string[] = [];
  const changes: { e: Evaluation; from: Verdict | undefined }[] = [];
  snaps.forEach((s, i) => {
    const p = prices[i];
    if (!p || p.status !== 'fulfilled') {
      failed.push(s.ticker);
      return;
    }
    const prev = previous.get(s.ticker);
    const e = evaluate(s, p.value, riskFree, prev, d.cfg, d.now);
    evaluations.push(e);
    if (e.verdict !== prev) changes.push({ e, from: prev });
  });

  const isMonday = new Date(d.now).getUTCDay() === 1;
  const weeklyDue = isMonday && (await d.store.getMeta(META_WEEK)) !== String(day);
  let sent: ValuationResult['sent'] = 'none';
  if (d.forceSummary || firstRun || weeklyDue) {
    await d.notifier.send(formatSummary(evaluations, failed, riskFree, d.cfg));
    sent = 'summary';
    if (weeklyDue) await d.store.setMeta(META_WEEK, String(day));
  } else if (changes.length) {
    await d.notifier.send(formatChanges(changes));
    sent = 'changes';
  }
  for (const { e } of changes) await d.store.setVerdict(e.ticker, e.verdict, d.now);
  if (failed.length === 0 || d.lastAttempt) await d.store.setMeta(META_DAY, String(day));
  return { skipped: false, evaluated: evaluations.length, changes: changes.length, failed, sent, evaluations };
}
