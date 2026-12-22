import { describe, expect, it } from 'vitest';
import { decide, groupOf, runClock, shouldRun, type DecideConfig, type OutMessage, type RunInput, type RunState, type TickerResult } from '../src/core/alerts/decide';
import { FOOTER, detailText, fullBlock, splitBlocks } from '../src/core/alerts/format';
import { ALERTS_CONFIG as A, VALUATION_CONFIG } from '../src/core/config';
import { addDays, isWeekday, localDate, localMinutes, previousBusinessDay } from '../src/core/dates';
import type { Evaluation, Verdict } from '../src/core/valuation/evaluate';
import type { WatchEntry } from '../src/core/valuation/point';
import { parsePortfolio, planWatchlist, type Plan } from '../src/core/watchlist';
import { entry } from './valuation.fixtures';

const CFG: DecideConfig = { alerts: A, cheapPercentile: VALUATION_CONFIG.cheapPercentile };
const at = (iso: string): number => Date.parse(iso);
/** lunes 14/12/2026, 08:17 de Argentina */
const MON = at('2026-12-14T11:17:00Z');

const tickers = (n: number): string[] => Array.from({ length: n }, (_, i) => `T${String(i + 1).padStart(2, '0')}`);
const list = (ts: readonly string[]): WatchEntry[] => ts.map((t) => entry({ ticker: t, name: `Empresa ${t}` }));

function ev(ticker: string, verdict: Verdict, percentile = 0.5, over: Partial<Evaluation> = {}): Evaluation {
  return {
    ticker,
    asOf: '2026-12-11',
    configVersion: 'val1-00000000',
    primary: 'pe',
    verdict,
    percentile: verdict === 'sin_datos' ? null : percentile,
    current: verdict === 'sin_datos' ? null : 27.4,
    history: { window: 120, valid: 120, excluded: { no_price: 0, no_facts: 0, non_positive: 0, missing_balance: 0 }, median: 25.1 },
    today: { priceDate: '2026-12-11', price: 62.1, marketCap: 1, ev: 1, pe: 27.4, evEbitda: 10, fcfYield: 0.04, pb: 3, basis: 'ttm', periodEnd: '2026-09-30' },
    impliedGrowth: 0.041,
    flags: [],
    ...(verdict === 'sin_datos' ? { reason: { kind: 'no_price' as const } } : {}),
    ...over,
  };
}

const state = (verdicts: Record<string, Verdict>, over: Partial<RunState['public']> = {}, priv: RunState['private'] = { lastOtherMessageDay: '2026-12-10', lastMessageDay: '2026-12-10' }): RunState => ({
  public: { v: 1, verdicts, failures: { count: 0, alerted: false }, lastMonthlyCheck: '2026-12', lastProcessedDay: '2026-12-11', ...over },
  private: priv,
});

function run(opts: { ts: string[]; portfolio?: string[]; verdicts: Record<string, Verdict | null>; prev: RunState | null; mode?: 'scheduled' | 'manual'; now?: number; percentiles?: Record<string, number> }) {
  const plan = planWatchlist(list(opts.ts), opts.portfolio ?? [], A);
  const results: TickerResult[] = opts.ts.map((t) => {
    const v = opts.verdicts[t];
    return v === null || v === undefined ? { ticker: t, ok: false } : { ticker: t, ok: true, evaluation: ev(t, v, opts.percentiles?.[t] ?? 0.5) };
  });
  const input: RunInput = { state: opts.prev, mode: opts.mode ?? 'scheduled', clock: runClock(opts.now ?? MON, A), plan, results };
  return decide(input, CFG);
}

const kinds = (ms: readonly OutMessage[]) => ms.map((m) => m.kind);
const text = (m: OutMessage | undefined) => (m?.chunks ?? []).map((c) => c.text).join('\n\n');
const same = (ts: string[], v: Verdict) => Object.fromEntries(ts.map((t) => [t, v])) as Record<string, Verdict>;

describe('lista de seguimiento y cartera', () => {
  it('cartera desde el secreto', () => {
    expect(parsePortfolio(' ko, YPF,,ko ')).toEqual(['KO', 'YPF']);
    expect(parsePortfolio(undefined)).toEqual([]);
    expect(parsePortfolio('')).toEqual([]);
  });

  it('tamaños: de 3 a 20; 15 completas y el resto solo categoría', () => {
    expect(planWatchlist(list(tickers(2)), [], A)).toEqual({ ok: false, errors: [{ kind: 'too_few', count: 2, min: 3 }] });
    expect(planWatchlist(list(tickers(3)), [], A).ok).toBe(true);
    expect(planWatchlist(list(tickers(21)), [], A)).toEqual({ ok: false, errors: [{ kind: 'too_many', count: 21, max: 20 }] });
    const p = planWatchlist(list(tickers(20)), [], A) as Extract<Plan, { ok: true }>;
    expect(p.entries.filter((e) => e.tier === 'full')).toHaveLength(15);
    expect(p.entries[14]?.entry.ticker).toBe('T15');
    expect(p.entries[15]).toMatchObject({ tier: 'category', entry: { ticker: 'T16' } });
  });

  it('primero la cartera (en el orden de la lista), después el resto', () => {
    const p = planWatchlist(list(tickers(20)), ['T20', 'T18'], A) as Extract<Plan, { ok: true }>;
    expect(p.entries.slice(0, 3).map((e) => [e.entry.ticker, e.tier, e.inPortfolio])).toEqual([
      ['T18', 'full', true],
      ['T20', 'full', true],
      ['T01', 'full', false],
    ]);
    expect(p.entries.filter((e) => e.tier === 'category').map((e) => e.entry.ticker)).toEqual(['T14', 'T15', 'T16', 'T17', 'T19']);
  });

  it('errores: repetida, cartera fuera de la lista, cartera de más de 15', () => {
    expect(planWatchlist(list(['A', 'B', 'A']), [], A)).toEqual({ ok: false, errors: [{ kind: 'duplicate', ticker: 'A' }] });
    expect(planWatchlist(list(['A', 'B', 'C']), ['Z'], A)).toEqual({ ok: false, errors: [{ kind: 'portfolio_not_in_list', ticker: 'Z' }] });
    expect(planWatchlist(list(tickers(16)), tickers(16), A)).toEqual({ ok: false, errors: [{ kind: 'portfolio_too_big', count: 16, max: 15 }] });
    expect(planWatchlist(list(tickers(16)), tickers(15), A).ok).toBe(true);
  });
});

describe('reloj de la corrida', () => {
  it('fecha y hora de Argentina (UTC−3)', () => {
    expect(localDate(at('2026-12-15T02:00:00Z'), -180)).toBe('2026-12-14');
    expect(localMinutes(at('2026-12-14T11:17:00Z'), -180)).toBe(8 * 60 + 17);
    expect(isWeekday('2026-12-12')).toBe(false);
    expect(previousBusinessDay('2026-12-14')).toBe('2026-12-11');
    expect(previousBusinessDay('2026-12-15')).toBe('2026-12-14');
    expect(previousBusinessDay('2026-12-13')).toBe('2026-12-11');
  });

  it('día evaluado = hábil anterior; atrasado desde las 9', () => {
    expect(runClock(MON, A)).toEqual({ runDate: '2026-12-14', asOf: '2026-12-11', late: false });
    expect(runClock(at('2026-12-14T11:59:00Z'), A).late).toBe(false);
    expect(runClock(at('2026-12-14T12:00:00Z'), A).late).toBe(true);
  });

  it('el segundo disparo no trabaja si el día ya se procesó; a mano, siempre', () => {
    const c = runClock(MON, A);
    expect(shouldRun(null, c, 'scheduled')).toBe(true);
    expect(shouldRun(state({}, { lastProcessedDay: '2026-12-11' }).public, c, 'scheduled')).toBe(true);
    expect(shouldRun(state({}, { lastProcessedDay: '2026-12-14' }).public, c, 'scheduled')).toBe(false);
    expect(shouldRun(state({}, { lastProcessedDay: '2026-12-14' }).public, c, 'manual')).toBe(true);
    expect(shouldRun(null, runClock(at('2026-12-12T11:17:00Z'), A), 'scheduled')).toBe(false);
  });
});

describe('qué cambio avisa (§6.1)', () => {
  it.each([
    [true, 'normal', 'cara', 'red'],
    [true, 'barata', 'sin_datos', 'red'],
    [true, 'normal', 'barata', 'orange'],
    [true, 'cara', 'normal', 'orange'],
    [true, 'sin_datos', 'normal', 'orange'],
    [true, undefined, 'normal', 'orange'],
    [true, 'cara', 'cara', 'unchanged'],
    [false, 'normal', 'barata', 'orange'],
    [false, undefined, 'barata', 'orange'],
    [false, 'barata', 'barata', 'unchanged'],
    [false, 'normal', 'cara', 'unchanged'],
    [false, 'normal', 'sin_datos', 'unchanged'],
    [false, 'barata', 'normal', 'unchanged'],
  ] as const)('cartera=%s %s → %s: %s', (owned, prev, cur, group) => {
    expect(groupOf(owned, prev, cur)).toBe(group);
  });
});

describe('decide', () => {
  const ts = ['KO', 'YPF', 'MSFT'];

  it('día sin cambios: solo el testigo diario, silencioso y sin botones; el día queda procesado', () => {
    const out = run({ ts, verdicts: same(ts, 'normal'), prev: state(same(ts, 'normal')) });
    expect(out.messages).toEqual([{ kind: 'quiet', silent: true, chunks: [{ text: '✅ Sin novedades — cierre del 11/12/2026\n3 de 3 acciones evaluadas.' }] }]);
    expect(out.evaluated).toBe(true);
    expect(out.state.public.lastProcessedDay).toBe('2026-12-14');
    // no cuenta para los 30 días del mensual: si contara, el resumen mensual no saldría nunca
    expect(out.state.private).toEqual({ lastMessageDay: '2026-12-14', lastOtherMessageDay: '2026-12-10' });
  });

  it('una de tu cartera pasa a "cara": Revisar hoy, con sus números y el pie', () => {
    const out = run({ ts, portfolio: ['KO'], verdicts: { ...same(ts, 'normal'), KO: 'cara' }, prev: state(same(ts, 'normal')) });
    expect(kinds(out.messages)).toEqual(['news']);
    const t = text(out.messages[0]);
    expect(t).toContain('🔴 <b>Revisar hoy (1)</b>');
    expect(t).toContain('💼 <b>KO</b> · Empresa KO — <b>cara</b> (antes: normal)');
    expect(t).toContain('USD 62,10 · P/E 27,4 (mediana 25,1) · percentil 50 %');
    expect(t).toContain('cierre del 11/12/2026');
    expect(t).not.toContain('Crecimiento implícito');
    expect(t.endsWith(FOOTER)).toBe(true);
    expect(t).not.toContain('Sin cambios');
    expect(out.messages[0]?.silent).toBe(false);
    expect(out.state.private.lastMessageDay).toBe('2026-12-14');
  });

  it('una que no tenés entra en "barata": Para mirar; si pasa a "cara", se guarda sin avisar', () => {
    const cheap = run({ ts, verdicts: { ...same(ts, 'normal'), MSFT: 'barata' }, prev: state(same(ts, 'normal')) });
    expect(text(cheap.messages[0])).toContain('🟠 <b>Para mirar (1)</b>');
    const pricey = run({ ts, verdicts: { ...same(ts, 'normal'), MSFT: 'cara' }, prev: state(same(ts, 'normal')) });
    expect(kinds(pricey.messages)).toEqual(['quiet']);
    expect(pricey.state.public.verdicts.MSFT).toBe('cara');
  });

  it('una que no tenés sale de "barata": aviso aparte y silencioso', () => {
    const out = run({ ts, verdicts: same(ts, 'normal'), prev: state({ ...same(ts, 'normal'), YPF: 'barata' }) });
    expect(kinds(out.messages)).toEqual(['left_cheap']);
    expect(out.messages[0]?.silent).toBe(true);
    expect(text(out.messages[0])).toBe('🔕 Salió de "barata": <b>YPF</b> (ahora normal).');
    // no es una novedad, pero sí un mensaje enviado (spec §6.1): cuenta para los 30 días del mensual
    expect(out.state.private).toEqual({ lastMessageDay: '2026-12-14', lastOtherMessageDay: '2026-12-14' });
  });

  it('una de tu cartera sale de "barata": va en Para mirar, no en el aviso silencioso', () => {
    const out = run({ ts, portfolio: ['YPF'], verdicts: same(ts, 'normal'), prev: state({ ...same(ts, 'normal'), YPF: 'barata' }) });
    expect(kinds(out.messages)).toEqual(['news']);
    expect(text(out.messages[0])).toContain('🟠 <b>Para mirar (1)</b>');
  });

  it('la corrida a mano no consume la revisión del mensual', () => {
    const prev = state(same(ts, 'normal'), { lastMonthlyCheck: '2026-11' });
    const out = run({ ts, verdicts: same(ts, 'normal'), prev, mode: 'manual', now: at('2026-12-01T11:17:00Z') });
    expect(out.state.public.lastMonthlyCheck).toBe('2026-11');
  });

  it('orden dentro del grupo: cartera, percentil más extremo, "solo categoría" al final con botón', () => {
    const all = tickers(20);
    const verdicts = { ...same(all, 'barata') };
    const out = run({ ts: all, portfolio: ['T20'], verdicts, prev: state(same(all, 'normal')), percentiles: { T01: 0.2, T02: 0.05, T20: 0.24, T16: 0.01 } });
    const t = text(out.messages[0]);
    expect(t).toContain('🟠 <b>Para mirar (20)</b>');
    const order = [...t.matchAll(/<b>(T\d\d)<\/b>/g)].map((m) => m[1]);
    expect(order.slice(0, 3)).toEqual(['T20', 'T02', 'T01']);
    expect(order.slice(-5)).toEqual(['T16', 'T15', 'T17', 'T18', 'T19']);
    expect(t).toContain('<b>T16</b> — <b>barata</b> (antes: normal)');
    expect(t).not.toMatch(/T16<\/b> · /);
    const chunks = out.messages[0]?.chunks ?? [];
    const buttons = chunks[chunks.length - 1]?.buttons?.flat().map((b) => b.data);
    expect(buttons).toEqual(['detalle:T15', 'detalle:T16', 'detalle:T17', 'detalle:T18', 'detalle:T19']);
    for (const c of chunks.slice(0, -1)) expect(c.buttons).toBeUndefined();
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(A.maxMessageChars);
  });

  it('sin estado (primera vez o perdido): resumen completo por única vez', () => {
    const out = run({ ts, verdicts: same(ts, 'normal'), prev: null });
    expect(kinds(out.messages)).toEqual(['summary']);
    expect(text(out.messages[0])).toContain('⚪ <b>Sin cambios (3)</b>');
    const next = decide(
      { state: out.state, mode: 'scheduled', clock: runClock(at('2026-12-15T11:17:00Z'), A), plan: planWatchlist(list(ts), [], A), results: ts.map((t) => ({ ticker: t, ok: true, evaluation: ev(t, 'normal') })) },
      CFG,
    );
    expect(kinds(next.messages)).toEqual(['quiet']);
  });

  it('corrida a mano: siempre el resumen completo, con la más cerca de entrar en "barata"', () => {
    const out = run({ ts, portfolio: ['KO'], verdicts: same(ts, 'normal'), prev: state(same(ts, 'normal')), mode: 'manual', percentiles: { YPF: 0.31, KO: 0.4, MSFT: 0.6 } });
    const t = text(out.messages[0]);
    expect(kinds(out.messages)).toEqual(['summary']);
    expect(t).toContain('(corrida a mano)');
    expect(t).toContain('Nada nuevo: ninguna acción de tu lista está barata.');
    expect(t).toContain('Más cerca de entrar en "barata": <b>YPF</b> (percentil 31 %; entra con 25 %).');
    expect(t).toContain('💼 <b>KO</b> — normal · P/E 27,4 · percentil 40 %');
    expect(out.state.public.lastMonthlyCheck).toBe('2026-12');
  });

  it('resumen con baratas las nombra', () => {
    const out = run({ ts, verdicts: { ...same(ts, 'normal'), YPF: 'barata' }, prev: state({ ...same(ts, 'normal'), YPF: 'barata' }), mode: 'manual' });
    expect(text(out.messages[0])).toContain('Baratas frente a su historia: <b>YPF</b>.');
  });

  it('el testigo diario también dice si sale atrasado', () => {
    const out = run({ ts, verdicts: same(ts, 'normal'), prev: state(same(ts, 'normal')), now: at('2026-12-14T12:30:00Z') });
    expect(kinds(out.messages)).toEqual(['quiet']);
    expect(text(out.messages[0])).toContain('⏰ Sale atrasado');
  });

  it('aviso atrasado', () => {
    const out = run({ ts, portfolio: ['KO'], verdicts: { ...same(ts, 'normal'), KO: 'cara' }, prev: state(same(ts, 'normal')), now: at('2026-12-14T12:30:00Z') });
    expect(text(out.messages[0])).toContain('⏰ Sale atrasado');
  });

  it('acciones que no respondieron: conservan su categoría y no avisan; el resumen las nombra', () => {
    const out = run({ ts, portfolio: ['KO'], verdicts: { KO: null, YPF: 'normal', MSFT: 'normal' }, prev: state({ ...same(ts, 'normal'), KO: 'cara' }) });
    expect(kinds(out.messages)).toEqual(['quiet']);
    expect(text(out.messages[0])).toContain('2 de 3 acciones evaluadas.\nSin actualizar hoy (no respondieron las fuentes): <b>KO</b>.');
    expect(out.state.public.verdicts.KO).toBe('cara');
    const manual = run({ ts, portfolio: ['KO'], verdicts: { KO: null, YPF: 'normal', MSFT: 'normal' }, prev: state({ ...same(ts, 'normal'), KO: 'cara' }), mode: 'manual' });
    expect(text(manual.messages[0])).toContain('💼 <b>KO</b> — sin actualizar hoy (no respondieron las fuentes); sigue en "cara"');
  });

  it('una acción que sale de la lista no queda en el estado', () => {
    const out = run({ ts, verdicts: same(ts, 'normal'), prev: state({ ...same(ts, 'normal'), VIEJA: 'barata' }) });
    expect(Object.keys(out.state.public.verdicts).sort()).toEqual(['KO', 'MSFT', 'YPF']);
    expect(kinds(out.messages)).toEqual(['quiet']);
  });

  it('configuración rota: un aviso, no evalúa y el día queda procesado', () => {
    const out = run({ ts: ['KO', 'YPF', 'MSFT'], portfolio: ['AAPL'], verdicts: same(ts, 'normal'), prev: state(same(ts, 'normal')) });
    expect(kinds(out.messages)).toEqual(['config_error']);
    expect(text(out.messages[0])).toContain('AAPL está en tu cartera pero no en la lista de seguimiento.');
    expect(out.evaluated).toBe(false);
    expect(out.state.public.verdicts).toEqual(same(ts, 'normal'));
    expect(out.state.public.lastProcessedDay).toBe('2026-12-14');
  });
});

describe('fallas de las fuentes (§6.3)', () => {
  const ts = ['KO', 'YPF', 'MSFT'];
  const down = same(ts, 'normal') as Record<string, Verdict | null>;
  for (const t of ts) down[t] = null;
  const day = (d: string) => at(`${d}T11:17:00Z`);

  it('un único aviso a los 3 días hábiles seguidos; el segundo disparo no cuenta doble; un día bueno reinicia', () => {
    let s: RunState | null = state(same(ts, 'normal'));
    const sent: string[] = [];
    const days = ['2026-12-14', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-16', '2026-12-17'];
    for (const d of days) {
      const out = run({ ts, verdicts: down, prev: s, now: day(d) });
      expect(out.evaluated).toBe(false);
      expect(out.state.public.lastProcessedDay).toBe('2026-12-11');
      if (out.messages.length) sent.push(d);
      s = out.state;
    }
    expect(sent).toEqual(['2026-12-16']);
    expect(s?.public.failures).toEqual({ count: 4, lastDay: '2026-12-17', alerted: true });
    expect(s?.public.verdicts).toEqual(same(ts, 'normal'));
    const ok = run({ ts, verdicts: same(ts, 'normal'), prev: s, now: day('2026-12-18') });
    expect(ok.state.public.failures).toEqual({ count: 0, alerted: false });
  });

  it('a mano, si no puede evaluar, lo dice', () => {
    const out = run({ ts, verdicts: down, prev: state(same(ts, 'normal')), mode: 'manual' });
    expect(kinds(out.messages)).toEqual(['problem']);
  });
});

describe('mensaje mensual garantizado (§6.2, criterio 7)', () => {
  const ts = ['KO', 'YPF', 'MSFT'];

  it('primera corrida del mes y más de 30 días sin otros mensajes', () => {
    const prev = (last: string) => state(same(ts, 'normal'), { lastMonthlyCheck: '2026-11' }, { lastOtherMessageDay: last, lastMessageDay: last });
    const dec1 = at('2026-12-01T11:17:00Z');
    expect(kinds(run({ ts, verdicts: same(ts, 'normal'), prev: prev('2026-10-31'), now: dec1 }).messages)).toEqual(['monthly']);
    expect(run({ ts, verdicts: same(ts, 'normal'), prev: prev('2026-11-01'), now: dec1 }).messages.map((m) => m.kind)).toEqual(['quiet']);
    const done = run({ ts, verdicts: same(ts, 'normal'), prev: prev('2026-11-01'), now: dec1 });
    expect(done.state.public.lastMonthlyCheck).toBe('2026-12');
  });

  it('con novedades el mismo día, sale un solo mensaje (el resumen, con las novedades arriba)', () => {
    const prev = state(same(ts, 'normal'), { lastMonthlyCheck: '2026-11' }, { lastOtherMessageDay: '2026-10-01' });
    const out = run({ ts, portfolio: ['KO'], verdicts: { ...same(ts, 'normal'), KO: 'cara' }, prev, now: at('2026-12-01T11:17:00Z') });
    expect(kinds(out.messages)).toEqual(['monthly']);
    const t = text(out.messages[0]);
    expect(t.indexOf('Revisar hoy')).toBeLessThan(t.indexOf('Sin cambios'));
  });

  it('90 días sin cambios, con dos disparos por día: un mensaje por día hábil, un mensual por mes y ninguno repetido', () => {
    let s: RunState = state(same(ts, 'normal'), { lastMonthlyCheck: '2026-12', lastProcessedDay: '2026-12-30' }, { lastOtherMessageDay: '2026-12-30', lastMessageDay: '2026-12-30' });
    const sent: string[] = [];
    const weekdays: string[] = [];
    for (let d = '2026-12-31'; d <= '2027-03-31'; d = addDays(d, 1)) {
      if (isWeekday(d)) weekdays.push(d);
      for (const hhmm of ['11:17', '11:47']) {
        const clock = runClock(at(`${d}T${hhmm}:00Z`), A);
        if (!shouldRun(s.public, clock, 'scheduled')) continue;
        const out = run({ ts, verdicts: same(ts, 'normal'), prev: s, now: at(`${d}T${hhmm}:00Z`) });
        for (const m of out.messages) sent.push(`${d} ${m.kind}`);
        s = out.state;
      }
    }
    expect(sent.filter((x) => x.endsWith('monthly'))).toEqual(['2027-02-01 monthly', '2027-03-01 monthly']);
    expect(sent.map((x) => x.slice(0, 10))).toEqual(weekdays);
  });
});

describe('privacidad: el estado público no delata la cartera', () => {
  it('con y sin cartera, el estado público es idéntico (las fechas de mensajes van aparte)', () => {
    const ts = ['KO', 'YPF', 'MSFT'];
    const prev = state(same(ts, 'normal'));
    const verdicts = { ...same(ts, 'normal'), KO: 'cara' as Verdict };
    const owned = run({ ts, portfolio: ['KO'], verdicts, prev });
    const none = run({ ts, verdicts, prev });
    expect(owned.messages).toHaveLength(1);
    expect(kinds(none.messages)).toEqual(['quiet']);
    expect(owned.state.public).toEqual(none.state.public);
    expect(owned.state.private).not.toEqual(none.state.private);
  });
});

describe('formato', () => {
  it('sin datos, alertas y escape de HTML', () => {
    const e = entry({ ticker: 'YPF', name: 'YPF <S.A.> & Cía' });
    const t = fullBlock(e, ev('YPF', 'sin_datos', 0, { flags: [{ kind: 'annual_only', periodEnd: '2025-12-31' }, { kind: 'tax_rate', rate: 0.62 }] }), 'barata', true);
    expect(t).toContain('YPF &lt;S.A.&gt; &amp; Cía');
    expect(t).toContain('<b>sin datos</b> (antes: barata)');
    expect(t).toContain('USD 62,10 · Sin datos: sin precio reciente');
    expect(t).toContain('⚠️ Solo datos anuales (último cierre 31/12/2025)');
    expect(t).toContain('⚠️ Tasa de impuesto atípica (62 %)');
  });

  it('detalle del botón: dice de qué cierre son los números y nunca marca la cartera', () => {
    const t = detailText(entry({ ticker: 'T16' }), ev('T16', 'barata', 0.2));
    expect(t).toContain('Números del cierre del 11/12/2026');
    expect(t).not.toContain('💼');
  });

  it('partir mensajes: sin cortar bloques; un bloque que no entra es error', () => {
    expect(splitBlocks(['aaa', 'bbb', 'ccc'], 8)).toEqual(['aaa\n\nbbb', 'ccc']);
    expect(splitBlocks(['aaa'], 3)).toEqual(['aaa']);
    expect(() => splitBlocks(['aaaa'], 3)).toThrow(/no entra/);
  });
});
