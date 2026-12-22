/**
 * Qué mensajes salen en una corrida y cómo queda el estado (spec §5 y §6). Puro: el tiempo entra por `now`.
 *
 * El estado tiene dos partes. `public` va tal cual a la rama `estado` (pública): categorías, día procesado, fallas.
 * `private` (fechas de mensajes) NO puede ir en claro: cruzada con el historial público de categorías revelaría qué
 * acciones están en la cartera (p. ej. un mensaje el día en que solo una acción pasó a "cara"). La app la guarda cifrada.
 */
import type { AlertsConfig } from '../config';
import { daysBetween, isWeekday, localDate, localMinutes, previousBusinessDay } from '../dates';
import type { Evaluation, Verdict } from '../valuation/evaluate';
import type { PlannedEntry, Plan } from '../watchlist';
import { FOOTER, VERDICT_LABEL, categoryLine, compactLine, dmy, esc, failedLine, fullBlock, pct, planErrorText, splitBlocks } from './format';

export interface PublicState {
  v: 1;
  /** fecha local de la última corrida que terminó (el segundo disparo del día no repite) */
  lastProcessedDay?: string;
  /** mes (AAAA-MM) en que ya se revisó si correspondía el mensaje mensual */
  lastMonthlyCheck?: string;
  /** última categoría de cada acción de la lista */
  verdicts: Record<string, Verdict>;
  /** días hábiles seguidos sin poder evaluar y si ya se avisó */
  failures: { count: number; lastDay?: string; alerted: boolean };
}

export interface PrivateState {
  /** fecha local del último mensaje que no fue el mensual garantizado ni el diario "sin novedades" */
  lastOtherMessageDay?: string;
  /** fecha local del último mensaje de cualquier tipo */
  lastMessageDay?: string;
  /** mensajes con botones "Ver detalle" todavía sin quitar (spec §6.6): los maneja la app */
  buttonMessages?: { messageId: number; sentAt: number }[];
}

export interface RunState {
  public: PublicState;
  private: PrivateState;
}

export const emptyPublicState = (): PublicState => ({ v: 1, verdicts: {}, failures: { count: 0, alerted: false } });

export type RunMode = 'scheduled' | 'manual';

export interface RunClock {
  /** fecha local de la corrida */
  runDate: string;
  /** día evaluado: el hábil anterior (se usa su cierre) */
  asOf: string;
  /** después de la hora límite (9 de Argentina) */
  late: boolean;
}

export function runClock(now: number, cfg: AlertsConfig): RunClock {
  const runDate = localDate(now, cfg.utcOffsetMinutes);
  return { runDate, asOf: previousBusinessDay(runDate), late: localMinutes(now, cfg.utcOffsetMinutes) >= cfg.lateAfterLocalMinutes };
}

/** El disparo programado no trabaja si el día ya se procesó; la corrida a mano siempre. Los fines de semana no corre. */
export function shouldRun(state: PublicState | null, clock: RunClock, mode: RunMode): boolean {
  if (mode === 'manual') return true;
  return isWeekday(clock.runDate) && state?.lastProcessedDay !== clock.runDate;
}

/** Resultado de una acción: su evaluación, o que ninguna fuente respondió hoy (no es "sin datos": no se avisa). */
export type TickerResult = { ticker: string; ok: true; evaluation: Evaluation } | { ticker: string; ok: false };

export type MessageKind = 'quiet' | 'news' | 'summary' | 'monthly' | 'left_cheap' | 'problem' | 'config_error';

export interface OutChunk {
  text: string;
  buttons?: { text: string; data: string }[][];
}

export interface OutMessage {
  kind: MessageKind;
  silent: boolean;
  chunks: OutChunk[];
}

export interface RunInput {
  /** null = no hay estado (primera vez o se perdió): sale un resumen completo, por única vez */
  state: RunState | null;
  mode: RunMode;
  clock: RunClock;
  plan: Plan;
  /** un resultado por acción del plan (se ignora si el plan tiene errores) */
  results: readonly TickerResult[];
}

export interface RunOutput {
  messages: OutMessage[];
  state: RunState;
  /** la corrida evaluó (aunque haya acciones sin actualizar) */
  evaluated: boolean;
}

type Group = 'red' | 'orange' | 'unchanged';

interface Row {
  p: PlannedEntry;
  previous: Verdict | undefined;
  ev?: Evaluation;
  group: Group;
}

/** Grupo de una acción evaluada según su cambio (spec §6.1 y §6.4). */
export function groupOf(inPortfolio: boolean, previous: Verdict | undefined, current: Verdict): Group {
  if (inPortfolio) {
    if (previous === current) return 'unchanged';
    return current === 'sin_datos' || current === 'cara' ? 'red' : 'orange';
  }
  return current === 'barata' && previous !== 'barata' ? 'orange' : 'unchanged';
}

const extremeness = (ev: Evaluation | undefined): number => (ev?.percentile != null ? Math.abs(ev.percentile - 0.5) : -1);

/** Primero la cartera, después por percentil más extremo; las "solo categoría" al final. */
function sortRows(rows: Row[]): Row[] {
  const rank = (r: Row) => (r.p.inPortfolio ? 0 : r.p.tier === 'full' ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b) || extremeness(b.ev) - extremeness(a.ev) || (a.p.entry.ticker < b.p.entry.ticker ? -1 : 1));
}

const GROUP_TITLE: Readonly<Record<Group, string>> = { red: '🔴 <b>Revisar hoy', orange: '🟠 <b>Para mirar', unchanged: '⚪ <b>Sin cambios' };

function groupBlocks(group: Group, rows: Row[], failed: Row[]): string[] {
  const list = sortRows(rows);
  const blocks = list.map((r) => {
    const ev = r.ev as Evaluation;
    if (group === 'unchanged') return compactLine(r.p.entry, ev, r.p.inPortfolio, r.p.tier === 'full');
    return r.p.tier === 'full' ? fullBlock(r.p.entry, ev, r.previous, r.p.inPortfolio) : categoryLine(r.p.entry, ev, r.previous);
  });
  if (group === 'unchanged') {
    for (const r of sortRows(failed)) blocks.push(failedLine(r.p.entry, r.p.inPortfolio, r.previous));
    // "Sin cambios" va en una línea por acción: un solo bloque
    if (!blocks.length) return [];
    return [`${GROUP_TITLE[group]} (${blocks.length})</b>\n${blocks.join('\n')}`];
  }
  if (!blocks.length) return [];
  blocks[0] = `${GROUP_TITLE[group]} (${blocks.length})</b>\n${blocks[0]}`;
  return blocks;
}

function buttonsFor(rows: readonly Row[], cfg: AlertsConfig): OutChunk['buttons'] {
  const tickers = rows.filter((r) => r.p.tier === 'category').map((r) => r.p.entry.ticker);
  if (!tickers.length) return undefined;
  const out: { text: string; data: string }[][] = [];
  for (let i = 0; i < tickers.length; i += cfg.buttonsPerRow) {
    out.push(tickers.slice(i, i + cfg.buttonsPerRow).map((t) => ({ text: `Ver detalle ${t}`, data: `detalle:${t}` })));
  }
  return out;
}

function message(kind: MessageKind, blocks: string[], cfg: AlertsConfig, buttonRows: readonly Row[] = [], silent = false): OutMessage {
  const texts = splitBlocks(blocks, cfg.maxMessageChars);
  const buttons = buttonsFor(buttonRows, cfg);
  return {
    kind,
    silent,
    chunks: texts.map((text, i) => (i === texts.length - 1 && buttons ? { text, buttons } : { text })),
  };
}

const header = (text: string, clock: RunClock): string =>
  `${text} — cierre del ${dmy(clock.asOf)}${clock.late ? '\n⏰ Sale atrasado (después de las 9).' : ''}`;

/** Testigo diario (spec §6.2): la corrida terminó y no hay nada que avisar. Nombra las que no respondieron. */
function quietText(evaluated: number, failed: readonly Row[], clock: RunClock): string {
  const lines = [header('✅ Sin novedades', clock), `${evaluated} de ${evaluated + failed.length} acciones evaluadas.`];
  if (failed.length) lines.push(`Sin actualizar hoy (no respondieron las fuentes): ${sortRows([...failed]).map((r) => `<b>${esc(r.p.entry.ticker)}</b>`).join(', ')}.`);
  return lines.join('\n');
}

/** Encabezado del resumen: las baratas (o "nada nuevo") y la más cerca de entrar en "barata" (spec §6.2). */
function summaryIntro(rows: readonly Row[], cfg: { cheap: number }): string {
  const cheap = rows.filter((r) => r.ev?.verdict === 'barata').map((r) => `<b>${esc(r.p.entry.ticker)}</b>`);
  const lines = [cheap.length ? `Baratas frente a su historia: ${cheap.join(', ')}.` : 'Nada nuevo: ninguna acción de tu lista está barata.'];
  const candidates = rows.filter((r) => r.ev && r.ev.verdict !== 'barata' && r.ev.verdict !== 'sin_datos' && r.ev.percentile !== null);
  const closest = candidates.sort((a, b) => (a.ev?.percentile as number) - (b.ev?.percentile as number))[0];
  if (closest?.ev?.percentile != null) {
    lines.push(`Más cerca de entrar en "barata": <b>${esc(closest.p.entry.ticker)}</b> (percentil ${pct(closest.ev.percentile)}; entra con ${pct(cfg.cheap)}).`);
  }
  return lines.join('\n');
}

export interface DecideConfig {
  alerts: AlertsConfig;
  /** umbral de "barata" (para el texto del resumen) */
  cheapPercentile: number;
}

export function decide(input: RunInput, cfg: DecideConfig): RunOutput {
  const a = cfg.alerts;
  const { clock, mode, plan } = input;
  const prevPublic = input.state?.public ?? emptyPublicState();
  const priv: PrivateState = { ...(input.state?.private ?? {}) };
  const messages: OutMessage[] = [];
  const pub: PublicState = { ...prevPublic, verdicts: { ...prevPublic.verdicts }, failures: { ...prevPublic.failures } };

  const finish = (evaluated: boolean): RunOutput => {
    if (messages.length) {
      priv.lastMessageDay = clock.runDate;
      if (messages.some((m) => m.kind !== 'monthly' && m.kind !== 'quiet')) priv.lastOtherMessageDay = clock.runDate;
    }
    return { messages, state: { public: pub, private: priv }, evaluated };
  };

  // Configuración rota: no se evalúa nada; se avisa una vez por día (el día queda procesado).
  if (!plan.ok) {
    messages.push(message('config_error', [planErrorText(plan.errors)], a));
    pub.lastProcessedDay = clock.runDate;
    return finish(false);
  }

  const byTicker = new Map(input.results.map((r) => [r.ticker, r]));
  const rows: Row[] = [];
  const failed: Row[] = [];
  for (const p of plan.entries) {
    const previous = prevPublic.verdicts[p.entry.ticker];
    const r = byTicker.get(p.entry.ticker);
    if (!r || !r.ok) failed.push({ p, previous, group: 'unchanged' });
    else rows.push({ p, previous, ev: r.evaluation, group: groupOf(p.inPortfolio, previous, r.evaluation.verdict) });
  }

  // Nada se pudo evaluar: sin novedades falsas; el día no queda procesado (el segundo disparo reintenta).
  if (!rows.length) {
    if (pub.failures.lastDay !== clock.runDate) pub.failures = { ...pub.failures, count: pub.failures.count + 1, lastDay: clock.runDate };
    const text = (t: string) => message('problem', [`⚠️ ${t} Revisá la última corrida del workflow en GitHub.`], a);
    if (mode === 'manual') {
      messages.push(text('La corrida a mano no pudo evaluar ninguna acción: no respondieron las fuentes.'));
    } else if (pub.failures.count >= a.failureAlertDays && !pub.failures.alerted) {
      messages.push(text(`No pude evaluar ninguna acción en ${pub.failures.count} días hábiles seguidos.`));
      pub.failures.alerted = true;
    }
    return finish(false);
  }

  const runMonth = clock.runDate.slice(0, 7);
  const monthlyDue =
    mode === 'scheduled' &&
    prevPublic.lastMonthlyCheck !== runMonth &&
    (priv.lastOtherMessageDay === undefined || daysBetween(priv.lastOtherMessageDay, clock.runDate) > a.monthlySilenceDays);
  const fullSummary = mode === 'manual' || input.state === null || monthlyDue;

  const red = rows.filter((r) => r.group === 'red');
  const orange = rows.filter((r) => r.group === 'orange');
  const unchanged = rows.filter((r) => r.group === 'unchanged');

  if (fullSummary) {
    const kind: MessageKind = mode === 'manual' || input.state === null ? 'summary' : 'monthly';
    const titleText = mode === 'manual' ? '📊 <b>Resumen de valuación (corrida a mano)</b>' : kind === 'monthly' ? '📊 <b>Resumen mensual de valuación</b>' : '📊 <b>Resumen de valuación</b>';
    const blocks = [
      `${header(titleText, clock)}\n\n${summaryIntro(rows, { cheap: cfg.cheapPercentile })}`,
      ...groupBlocks('red', red, []),
      ...groupBlocks('orange', orange, []),
      ...groupBlocks('unchanged', unchanged, failed),
      FOOTER,
    ];
    messages.push(message(kind, blocks, a, rows));
  } else if (red.length || orange.length) {
    const blocks = [header('📊 <b>Novedades de valuación</b>', clock), ...groupBlocks('red', red, []), ...groupBlocks('orange', orange, []), FOOTER];
    messages.push(message('news', blocks, a, [...red, ...orange]));
  }

  // Aviso aparte y silencioso: una acción que no tenés sale de "barata" (spec §6.1).
  const leftCheap = rows.filter((r) => !r.p.inPortfolio && r.previous === 'barata' && r.ev?.verdict !== 'barata');
  if (leftCheap.length) {
    const lines = sortRows(leftCheap).map((r) => `<b>${esc(r.p.entry.ticker)}</b> (ahora ${VERDICT_LABEL[(r.ev as Evaluation).verdict]})`);
    messages.push(message('left_cheap', [`🔕 Salió de "barata": ${lines.join(', ')}.`], a, [], true));
  }

  // Ningún otro mensaje: el testigo diario, silencioso. Si un día hábil no llega nada, la corrida falló.
  if (!messages.length) messages.push(message('quiet', [quietText(rows.length, failed, clock)], a, [], true));

  // Estado: solo las acciones de la lista; las que no respondieron conservan su categoría (se comparan mañana).
  const verdicts: Record<string, Verdict> = {};
  for (const r of rows) verdicts[r.p.entry.ticker] = (r.ev as Evaluation).verdict;
  for (const r of failed) if (r.previous !== undefined) verdicts[r.p.entry.ticker] = r.previous;
  pub.verdicts = verdicts;
  pub.lastProcessedDay = clock.runDate;
  pub.failures = { count: 0, alerted: false };
  if (mode === 'scheduled') pub.lastMonthlyCheck = runMonth;
  return finish(true);
}
