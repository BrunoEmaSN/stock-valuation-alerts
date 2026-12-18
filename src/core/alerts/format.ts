/**
 * Texto de los mensajes de Telegram (HTML). Puro. Todo dato variable pasa por `esc`. Nunca se recorta: un mensaje largo
 * se parte en varios por bloques y, si un bloque solo no entra, es un error explícito.
 */
import type { DataFlag, Evaluation, NoDataReason, Verdict } from '../valuation/evaluate';
import type { IntrinsicFlag, IntrinsicNoValue, IntrinsicResult } from '../valuation/intrinsic';
import type { PrimaryMultiple, WatchEntry } from '../valuation/point';
import type { PlanError } from '../watchlist';

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Un formateador por cantidad de decimales: crearlo es caro (la página del informe formatea ~1000 números). */
const FORMATTERS = new Map<number, Intl.NumberFormat>();
export function num(x: number, digits: number): string {
  let f = FORMATTERS.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    FORMATTERS.set(digits, f);
  }
  return f.format(x);
}
/** Porcentaje sin decimales; lo que redondea a 0 se muestra "0 %", no "-0 %". */
export const pct = (x: number): string => `${num(Math.abs(x * 100) < 0.5 ? 0 : x * 100, 0)} %`;
export const pct1 = (x: number): string => `${num(x * 100, 1)} %`;
export const signedPct = (x: number): string => `${x > 0 ? '+' : ''}${pct(x)}`;
export const dmy = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export const VERDICT_LABEL: Readonly<Record<Verdict, string>> = { barata: 'barata', normal: 'normal', cara: 'cara', sin_datos: 'sin datos' };
const MULTIPLE_LABEL: Readonly<Record<PrimaryMultiple, string>> = { pe: 'P/E', ev_ebitda: 'EV/EBITDA' };

export const FOOTER =
  '<i>Tablero, no señal de compra. "Barata" o "cara" es frente a su propia historia, no una recomendación: la valuación ' +
  'dice algo del rendimiento a ~10 años y casi nada del de 1 año. "Revisar" es abrir el informe, no comprar ni vender.</i>';

export function flagText(f: DataFlag): string {
  switch (f.kind) {
    case 'annual_only':
      return `Solo datos anuales (último cierre ${dmy(f.periodEnd)}): emisor extranjero, las cifras pueden tener hasta ~15 meses de atraso.`;
    case 'negative_income':
      return 'Ganancia neta negativa: el P/E no aplica.';
    case 'tax_rate':
      return `Tasa de impuesto atípica (${pct(f.rate)}): posibles cargos o beneficios únicos.`;
    case 'ocf_jump':
      return `El flujo operativo cambió ${signedPct(f.change)} contra el año anterior: posibles pagos o cobros únicos.`;
    case 'shares_jump':
      return `Las acciones cambiaron ${signedPct(f.change)} en un año: ¿desdoblamiento o emisión? Revisá el ADR.`;
    case 'stale':
      return `Datos viejos: el último período informado cerró hace ${f.days} días (tope ${f.limit}).`;
    case 'missing_balance':
      return 'No se encontró la deuda o la caja: sin EV ni EV/EBITDA.';
  }
}

export function reasonText(r: NoDataReason, primary: PrimaryMultiple): string {
  switch (r.kind) {
    case 'no_price':
      return 'sin precio reciente';
    case 'current_not_computable':
      if (r.cause === 'non_positive') return primary === 'pe' ? 'ganancia de los últimos 12 meses ≤ 0' : 'EBITDA o EV ≤ 0';
      if (r.cause === 'missing_balance') return 'falta la deuda o la caja en los balances';
      if (r.cause === 'no_price') return 'sin precio reciente';
      return 'sin cifras presentadas en la SEC';
    case 'short_history':
      return `historia corta: ${r.valid} meses válidos de ${r.min} necesarios`;
    case 'too_many_excluded':
      return `${r.excluded} de ${r.window} meses quedaron fuera de la historia (tope ${pct(r.maxFraction)}): no representa a la empresa`;
  }
}

export function intrinsicFlagText(f: IntrinsicFlag): string {
  switch (f.kind) {
    case 'no_sbc':
      return 'La empresa no informa pagos en acciones: el flujo libre no los resta (sale más alto).';
    case 'no_da':
      return 'No se encontraron amortizaciones: se restó todo el capex como mantenimiento (flujo libre más bajo).';
    case 'no_working_capital':
      return `Sin capital de trabajo informado en ${f.years} ejercicio(s): la reinversión va sin él.`;
    case 'tax_fallback':
      return `Tasa de impuestos atípica o sin datos en ${f.years} ejercicio(s): se usó 21 %.`;
    case 'no_acquisitions':
      return `Sin adquisiciones informadas en ${f.years} ejercicio(s): el crecimiento va sin ellas (no compró nada o las informa con un concepto propio).`;
    case 'growth_clamped':
      return `El crecimiento calculado (${pct1(f.raw)}) se recortó a ${pct1(f.to)}.`;
  }
}

export function intrinsicReasonText(r: IntrinsicNoValue): string {
  switch (r.kind) {
    case 'missing_cash_flow':
      return 'falta el flujo operativo o el capex de los últimos 12 meses';
    case 'non_positive_fcf':
      return 'flujo de caja libre ≤ 0';
    case 'few_growth_years':
      return `${r.valid} ejercicios válidos para estimar el crecimiento (mínimo ${r.min})`;
    case 'no_rate':
      return 'sin tasa del bono a 10 años';
    case 'rate_below_terminal':
      return `la tasa de descuento (${pct1(r.rate)}) no supera el crecimiento perpetuo (${pct1(r.terminal)})`;
  }
}

/**
 * Valor intrínseco en dos líneas (spec §3.4): valor, margen y sensibilidad; crecimiento y tasa. Solo lo esencial: las
 * alertas del cálculo (pagos en acciones, capital de trabajo, impuestos) van al informe, salvo el crecimiento recortado,
 * que cambia mucho el valor.
 */
export function intrinsicLines(r: IntrinsicResult | undefined): string[] {
  if (!r) return [];
  if (!r.ok) return [`Valor intrínseco: sin valor (${intrinsicReasonText(r.reason)})`];
  const v = r.value;
  const delta = Math.round((v.growth - v.sensitivity.growth) * 100);
  const sens = delta > 0 ? ` · con ${delta} pts menos de crecimiento: USD ${num(v.sensitivity.perUnit, 2)}` : '';
  const clamped = v.flags.find((f) => f.kind === 'growth_clamped');
  const clampText = clamped && clamped.kind === 'growth_clamped' ? `, recortado desde ${pct1(clamped.raw)}` : '';
  return [
    `Valor intrínseco: <b>USD ${num(v.perUnit, 2)}</b> (margen ${signedPct(v.margin)})${sens}`,
    `Crecimiento 10 años: ${pct1(v.growth)}${clampText} (mediana de ${v.years.length} años; reinversión ${pct(v.medianReinvestmentRate)}, ROIC ${pct(v.medianRoic)}) · tasa ${pct1(v.discountRate)}`,
  ];
}

type Named = Pick<WatchEntry, 'ticker' | 'name'>;

const title = (e: Named, inPortfolio: boolean): string => `${inPortfolio ? '💼 ' : ''}<b>${esc(e.ticker)}</b>`;
const change = (ev: Evaluation, previous: Verdict | undefined): string =>
  `<b>${VERDICT_LABEL[ev.verdict]}</b>${previous !== undefined && previous !== ev.verdict ? ` (antes: ${VERDICT_LABEL[previous]})` : ''}`;

/** Bloque completo de una acción: categoría, precio, múltiplo frente a la mediana, percentil, crecimiento y alertas. */
export function fullBlock(e: Named, ev: Evaluation, previous: Verdict | undefined, inPortfolio: boolean): string {
  const lines = [`${title(e, inPortfolio)} · ${esc(e.name)} — ${change(ev, previous)}`];
  const m = MULTIPLE_LABEL[ev.primary];
  const price = ev.today ? `USD ${num(ev.today.price, 2)}` : undefined;
  if (ev.verdict === 'sin_datos') {
    lines.push([price, ev.reason ? `Sin datos: ${reasonText(ev.reason, ev.primary)}` : 'Sin datos'].filter(Boolean).join(' · '));
  } else {
    const median = ev.history.median !== null ? ` (mediana ${num(ev.history.median, 1)})` : '';
    lines.push(`${price} · ${m} ${num(ev.current ?? Number.NaN, 1)}${median} · percentil ${pct(ev.percentile ?? Number.NaN)}`);
  }
  lines.push(...intrinsicLines(ev.intrinsic));
  for (const f of ev.flags) lines.push(`⚠️ ${flagText(f)}`);
  return lines.join('\n');
}

/** Acción 16-20: solo la categoría (el detalle va por el botón). */
export const categoryLine = (e: WatchEntry, ev: Evaluation, previous: Verdict | undefined): string => `${title(e, false)} — ${change(ev, previous)}`;

/** Una línea por acción para el grupo "Sin cambios". */
export function compactLine(e: WatchEntry, ev: Evaluation, inPortfolio: boolean, full: boolean): string {
  const base = `${title(e, inPortfolio)} — ${VERDICT_LABEL[ev.verdict]}`;
  if (!full) return base;
  if (ev.verdict === 'sin_datos') return ev.reason ? `${base} (${reasonText(ev.reason, ev.primary)})` : base;
  const margin = ev.intrinsic?.ok ? ` · margen ${signedPct(ev.intrinsic.value.margin)}` : '';
  return `${base} · ${MULTIPLE_LABEL[ev.primary]} ${num(ev.current ?? Number.NaN, 1)} · percentil ${pct(ev.percentile ?? Number.NaN)}${margin}`;
}

export const failedLine = (e: WatchEntry, inPortfolio: boolean, previous: Verdict | undefined): string =>
  `${title(e, inPortfolio)} — sin actualizar hoy (no respondieron las fuentes)${previous ? `; sigue en "${VERDICT_LABEL[previous]}"` : ''}`;

/** Respuesta al botón "Ver detalle": los números de una acción y de qué cierre son (nunca dice si está en la cartera). */
export function detailText(e: Named, ev: Evaluation): string {
  return `${fullBlock(e, ev, undefined, false)}\n\n<i>Números del cierre del ${dmy(ev.asOf)} (última corrida).</i>`;
}

export function planErrorText(errors: readonly PlanError[]): string {
  const lines = errors.map((x) => {
    switch (x.kind) {
      case 'too_few':
        return `La lista tiene ${x.count} acciones: el mínimo es ${x.min}.`;
      case 'too_many':
        return `La lista tiene ${x.count} acciones: el máximo es ${x.max}.`;
      case 'duplicate':
        return `${esc(x.ticker)} está repetida en la lista.`;
      case 'portfolio_not_in_list':
        return `${esc(x.ticker)} está en tu cartera pero no en la lista de seguimiento.`;
      case 'portfolio_too_big':
        return `Tu cartera tiene ${x.count} acciones: como máximo ${x.max} (todas tienen que ser "completas").`;
    }
  });
  return `⚠️ <b>No evalué ninguna acción</b>: hay que corregir la configuración.\n${lines.map((l) => `• ${l}`).join('\n')}`;
}

/**
 * Parte un mensaje en trozos de hasta `max` caracteres sin cortar bloques (separados por línea en blanco). Error
 * explícito si un bloque solo no entra.
 */
export function splitBlocks(blocks: readonly string[], max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const b of blocks) {
    if (b.length > max) throw new Error(`un bloque de ${b.length} caracteres no entra en un mensaje (máximo ${max})`);
    const next = cur ? `${cur}\n\n${b}` : b;
    if (next.length > max) {
      out.push(cur);
      cur = b;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}
