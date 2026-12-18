/**
 * Página del informe a pedido (spec §6.7), armada del lado del servidor (Worker): HTML sin una línea de JavaScript, con
 * todo dato variable escapado. Arriba solo lo importante (precio, valor intrínseco, margen); las tablas, plegadas. Puro.
 */
import { FOOTER, VERDICT_LABEL, dmy, esc, flagText, intrinsicFlagText, intrinsicReasonText, num, pct, pct1, signedPct } from './alerts/format';
import type { Amount, People } from './insiders';
import type { Informe } from './report';
import type { YearRow } from './valuation/tables';

type N = number | null;

/** Escala de los montos según el tamaño de la empresa: miles de millones, millones o dólares. */
function scaleOf(inf: Informe): { div: number; label: string } {
  const big = Math.max(0, ...inf.tables.years.map((r) => Math.abs(r.income.revenue ?? r.cashFlow.ocf ?? 0)));
  if (big >= 1e10) return { div: 1e9, label: 'miles de millones de USD' };
  return big >= 1e7 ? { div: 1e6, label: 'millones de USD' } : { div: 1, label: 'USD' };
}

const dash = '—';
const pctCell = (x: N): string => (x === null ? dash : pct(x));

/**
 * Una fila de tabla: nombre y una celda por ejercicio. `sub` = fila secundaria (márgenes, crecimientos). `median` =
 * celda de la columna "Mediana" (solo en las tablas que la tienen).
 */
interface Line {
  name: string;
  cell: (r: YearRow) => string;
  sub?: boolean;
  median?: string;
}

function table(caption: string, years: readonly YearRow[], lines: readonly Line[]): string {
  const withMedian = lines.some((l) => l.median !== undefined);
  const first = years[0]?.end.slice(0, 4);
  const last = years[years.length - 1]?.end.slice(0, 4);
  const medianHead = withMedian ? `<th scope="col" class="med">Mediana ${esc(first === last ? (first ?? '') : `${first}-${last}`)}</th>` : '';
  const head = `<tr><th scope="col">${esc(caption)}</th>${years.map((r) => `<th scope="col">${esc(`${r.end.slice(5, 7)}/${r.end.slice(0, 4)}`)}</th>`).join('')}${medianHead}</tr>`;
  const body = lines
    .map(
      (l) =>
        `<tr${l.sub ? ' class="sub"' : ''}><th scope="row">${esc(l.name)}</th>${years.map((r) => `<td>${esc(l.cell(r))}</td>`).join('')}` +
        `${withMedian ? `<td class="med">${esc(l.median ?? '')}</td>` : ''}</tr>`,
    )
    .join('');
  return `<div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function section(title: string, inner: string, open = false): string {
  return `<details${open ? ' open' : ''}><summary>${esc(title)}</summary>${inner}</details>`;
}

/** Tarjeta de arriba: solo lo importante. */
function summary(inf: Informe): string {
  const ev = inf.evaluation;
  const out: string[] = [];
  if (!ev?.today) {
    out.push(`<p class="warn">Sin precio hoy (no respondieron las fuentes): sin valor intrínseco. Las tablas igual están abajo.</p>`);
    return `<section class="card">${out.join('')}</section>`;
  }
  const iv = ev.intrinsic;
  const price = `<div class="kpi"><span>Precio</span><b>USD ${esc(num(ev.today.price, 2))}</b></div>`;
  if (iv?.ok) {
    const v = iv.value;
    const tone = v.margin >= 0 ? 'pos' : 'neg';
    out.push(
      `<div class="kpis">${price}<div class="kpi"><span>Valor intrínseco</span><b>USD ${esc(num(v.perUnit, 2))}</b></div>` +
        `<div class="kpi ${tone}"><span>Margen de seguridad</span><b>${esc(signedPct(v.margin))}</b></div></div>`,
    );
    const delta = Math.round((v.growth - v.sensitivity.growth) * 100);
    if (delta > 0) out.push(`<p>Con ${delta} puntos menos de crecimiento: USD ${esc(num(v.sensitivity.perUnit, 2))} (margen ${esc(signedPct(v.sensitivity.margin))}).</p>`);
    out.push(
      `<p class="muted">Crecimiento años 1-10: ${esc(pct1(v.growth))} (mediana de ${v.years.length} años de reinversión × ROIC) · ` +
        `desde el año 11: ${esc(pct1(v.terminalGrowth))} · tasa de descuento ${esc(pct1(v.discountRate))}.</p>`,
    );
  } else {
    out.push(`<div class="kpis">${price}</div>`);
    out.push(`<p class="warn">Valor intrínseco: sin valor (${esc(iv ? intrinsicReasonText(iv.reason) : 'sin cifras de hoy')}).</p>`);
  }
  const cat = ev.verdict === 'sin_datos' ? 'sin datos' : `${VERDICT_LABEL[ev.verdict]} (percentil ${pct(ev.percentile ?? Number.NaN)})`;
  out.push(`<p class="muted">Frente a su propia historia: ${esc(cat)}.</p>`);
  return `<section class="card">${out.join('')}</section>`;
}

function dcfSection(inf: Informe, s: { div: number; label: string }): string {
  const iv = inf.evaluation?.intrinsic;
  if (!inf.dcf || !iv?.ok) return '';
  const v = iv.value;
  const m = (x: number): string => num(x / s.div, 1);
  const rows = inf.dcf.rows;
  const head = `<tr><th scope="col">Año</th>${rows.map((r) => `<th scope="col">${r.year}</th>`).join('')}<th scope="col">Terminal</th></tr>`;
  const fcf = `<tr><th scope="row">Flujo libre</th>${rows.map((r) => `<td>${esc(m(r.fcf))}</td>`).join('')}<td>${esc(m(inf.dcf.terminalValue))}</td></tr>`;
  const df = `<tr class="sub"><th scope="row">Factor de descuento</th>${rows.map((r) => `<td>${esc(num(r.discountFactor, 3))}</td>`).join('')}<td>${esc(num(rows[rows.length - 1]?.discountFactor ?? Number.NaN, 3))}</td></tr>`;
  const pv = `<tr><th scope="row">Valor presente</th>${rows.map((r) => `<td>${esc(m(r.presentValue))}</td>`).join('')}<td>${esc(m(inf.dcf.terminalPresentValue))}</td></tr>`;
  const intro =
    `<p>Flujo libre inicial (12 meses): ${esc(m(v.fcf0))} = flujo operativo − capex de mantenimiento (${esc(m(v.maintenanceCapex))}) − pagos en acciones. ` +
    `Crece ${esc(pct1(v.growth))} por año 10 años y después ${esc(pct1(v.terminalGrowth))} para siempre; se descuenta al ${esc(pct1(v.discountRate))} (bono a 10 años + prima de ${esc(pct1(inf.riskPremium))}).</p>`;
  const total = `<p>Valor del patrimonio: <b>${esc(m(inf.dcf.equityValue))}</b> ${esc(s.label)} → <b>USD ${esc(num(v.perUnit, 2))}</b> por acción.</p>`;
  return section('Cómo se llega al valor (DCF)', `${intro}<div class="scroll"><table><thead>${head}</thead><tbody>${fcf}${df}${pv}</tbody></table></div>${total}`);
}

/** Montos en dólares, cortos: "USD 7,96 M". */
function usd(x: number): string {
  if (Math.abs(x) >= 1e9) return `USD ${num(x / 1e9, 2)} mil M`;
  if (Math.abs(x) >= 1e6) return `USD ${num(x / 1e6, 2)} M`;
  return `USD ${num(x, 0)}`;
}
const amount = (a: Amount): string => (a.count === 0 ? 'nada' : `${num(a.shares, 0)} acciones (${usd(a.usd)}) en ${a.count} operación(es)`);
const cellUsd = (a: Amount): string => (a.count === 0 ? dash : usd(a.usd));
const link = (url: string, label: string): string => `<a href="${esc(url).replace(/"/g, '&quot;')}" rel="noopener noreferrer nofollow">${esc(label)}</a>`;

/** Texto de la IA: escapado; las viñetas "- " pasan a lista y **negrita** a <b> (después de escapar: no entra HTML). */
function aiText(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const fmt = (l: string): string => esc(l).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const items = lines.filter((l) => l.startsWith('- '));
  if (items.length === lines.length) return `<ul>${items.map((l) => `<li>${fmt(l.slice(2))}</li>`).join('')}</ul>`;
  return lines.map((l) => `<p>${fmt(l)}</p>`).join('');
}

function peopleSection(p: People): string {
  const out: string[] = [];
  out.push('<h3>Quiénes son</h3>');
  if (p.profile.ok) {
    const v = p.profile.value;
    out.push(aiText(v.text));
    out.push(`<p class="muted">Escrito por IA (${esc(v.model)}, con búsqueda web) el ${esc(dmy(v.generated))}: puede tener errores, revisá las fuentes.</p>`);
    out.push(`<ol class="src">${v.sources.map((x) => `<li>${link(x.url, x.title)}</li>`).join('')}</ol>`);
  } else out.push(`<p class="warn">No disponible: ${esc(p.profile.reason)}.</p>`);

  if (p.insiders.ok) {
    const v = p.insiders.value;
    out.push(`<h3>Compras y ventas en el mercado (formulario 4, del ${esc(dmy(v.from))} al ${esc(dmy(v.to))})</h3>`);
    out.push(
      `<p>Compraron: ${esc(amount(v.bought))}.<br>Vendieron: ${esc(amount(v.sold))}.<br>Vendieron con un plan programado (10b5-1): ${esc(amount(v.plannedSold))}.</p>`,
    );
    if (v.owners.length) {
      const head = '<tr><th scope="col">Directivo</th><th scope="col">Cargo</th><th scope="col">Compró</th><th scope="col">Vendió</th><th scope="col">Vendió con plan</th><th scope="col">Acciones que tiene</th></tr>';
      const rows = v.owners
        .map(
          (o) =>
            `<tr><th scope="row">${esc(o.name)}</th><td class="l">${esc(o.title)}</td><td>${esc(cellUsd(o.bought))}</td><td>${esc(cellUsd(o.sold))}</td>` +
            `<td>${esc(cellUsd(o.plannedSold))}</td><td>${esc(o.owned === null ? dash : num(o.owned, 0))}</td></tr>`,
        )
        .join('');
      out.push(`<div class="scroll"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div>`);
    }
    const share = v.ownedFraction === null ? '' : ` = ${num(v.ownedFraction * 100, 3)} % de las acciones en circulación`;
    out.push(
      `<p class="muted">${v.filings} formulario(s) en el período. Entre todos tienen ${esc(num(v.ownedTotal, 0))} acciones${esc(share)} (solo los que presentaron formularios en el período). ` +
        'No cuentan las acciones que da la empresa, los ejercicios de opciones ni las ventas para pagar impuestos.' +
        `${v.withoutPrice ? ` ${v.withoutPrice} operación(es) sin precio informado (no suman USD).` : ''}</p>`,
    );
  } else out.push(`<h3>Compras y ventas en el mercado</h3><p class="warn">No disponible: ${esc(p.insiders.reason)}.</p>`);

  out.push('<h3>Cambios en la dirección (8-K, ítem 5.02)</h3>');
  if (p.leadership.ok) {
    const v = p.leadership.value;
    out.push(
      v.length
        ? `<ul>${v.map((r) => `<li>${esc(dmy(r.filed))}: ${link(r.url, 'documento de la SEC')}</li>`).join('')}</ul><p class="muted">Altas, bajas o remuneración de directivos: el detalle está en cada documento.</p>`
        : '<p>Ninguno en el período.</p>',
    );
  } else out.push(`<p class="warn">No disponible: ${esc(p.leadership.reason)}.</p>`);
  return section('Equipo directivo', out.join(''));
}

function notes(inf: Informe): string {
  const items: string[] = [];
  if (!inf.inList) items.push('No está en tu lista de seguimiento: se usó P/E como múltiplo y la prima por defecto.');
  const iv = inf.evaluation?.intrinsic;
  for (const f of iv?.ok ? iv.value.flags : (iv?.flags ?? [])) items.push(intrinsicFlagText(f));
  for (const f of inf.evaluation?.flags ?? []) items.push(flagText(f));
  const src = [`balances: ${inf.sources.facts}`, inf.sources.prices ? `precios: ${inf.sources.prices}` : '', inf.sources.rate ? `tasa: ${inf.sources.rate}` : ''].filter(Boolean).join(' · ');
  items.push(`Fuentes: ${src}.`);
  items.push('Medianas de las tablas: 10 años. El crecimiento del valor intrínseco usa la mediana de los últimos 5.');
  items.push('Un "—" es un dato que la SEC no trae en su formato estándar (nunca se completa con 0).');
  if (inf.tables.years.length && inf.tables.years.every((r) => r.allocation.acquisitions === null)) {
    items.push('Adquisiciones: la empresa no las informa con el concepto estándar de la SEC (muchas grandes usan uno propio), así que el total de "¿Dónde fue el flujo libre?" puede quedar corto.');
  }
  if (inf.evaluation) items.push(`Parámetros: ${inf.evaluation.configVersion}.`);
  return section('Supuestos y avisos', `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`);
}

export function informePage(inf: Informe): string {
  const ys = inf.tables.years;
  const s = scaleOf(inf);
  const m = (x: N): string => (x === null ? dash : num(x / s.div, 1));
  const d2 = (x: N): string => (x === null ? dash : num(x, 2));
  const md = inf.tables.medians;

  const income = table(`Resultados (${s.label})`, ys, [
    { name: 'Ventas', cell: (r) => m(r.income.revenue) },
    { name: 'crecimiento', cell: (r) => pctCell(r.income.revenueGrowth), sub: true },
    { name: 'EBITDA', cell: (r) => m(r.income.ebitda) },
    { name: 'margen EBITDA', cell: (r) => pctCell(r.income.ebitdaMargin), sub: true },
    { name: 'Amortizaciones', cell: (r) => m(r.income.da) },
    { name: 'EBIT', cell: (r) => m(r.income.ebit) },
    { name: 'margen EBIT', cell: (r) => pctCell(r.income.ebitMargin), sub: true },
    { name: 'Intereses pagados', cell: (r) => m(r.income.interestExpense) },
    { name: 'Impuestos', cell: (r) => m(r.income.tax) },
    { name: 'tasa', cell: (r) => pctCell(r.income.taxRate), sub: true },
    { name: 'Ganancia neta', cell: (r) => m(r.income.netIncome) },
    { name: 'margen neto', cell: (r) => pctCell(r.income.netMargin), sub: true },
    { name: 'Beneficio por acción (USD)', cell: (r) => d2(r.income.eps) },
    { name: 'crecimiento', cell: (r) => pctCell(r.income.epsGrowth), sub: true },
    { name: 'Acciones diluidas', cell: (r) => m(r.income.dilutedShares) },
    { name: 'variación', cell: (r) => pctCell(r.income.sharesGrowth), sub: true },
  ]);
  const returns =
    table(`Capital invertido (${s.label})`, ys, [
      { name: 'NOPAT (EBIT × (1 − t))', cell: (r) => m(r.returns.nopat) + (r.returns.taxFallback ? '*' : '') },
      { name: inf.tables.deducts === 'cash' ? '− Caja e inversiones' : '− Valores negociables', cell: (r) => m(r.returns.deduction) },
      { name: '+ Deuda', cell: (r) => m(r.returns.debt) },
      { name: '+ Arrendamientos', cell: (r) => m(r.returns.leases) },
      { name: '+ Patrimonio', cell: (r) => m(r.returns.equity) },
      { name: 'Capital invertido', cell: (r) => m(r.returns.investedCapital) },
      { name: 'ROE', cell: (r) => pctCell(r.returns.roe) },
      { name: 'ROIC', cell: (r) => pctCell(r.returns.roic) },
      { name: inf.tables.reinvestmentIncludesAcquisitions ? 'Tasa de reinversión (con adquisiciones)' : 'Tasa de reinversión', cell: (r) => pctCell(r.returns.reinvestmentRate) },
      { name: 'Reinversión × ROIC', cell: (r) => pctCell(r.returns.growth), sub: true },
    ]) +
    `<p class="muted">Medianas de 10 años: ROE ${esc(pctCell(md.roe))} · ROIC ${esc(pctCell(md.roic))} · reinversión ${esc(pctCell(md.reinvestmentRate))} · reinversión × ROIC ${esc(pctCell(md.growth))}.` +
    `${ys.some((r) => r.returns.taxFallback) ? ' * Tasa de impuestos atípica: NOPAT con 21 %.' : ''}</p>`;
  const cash = table(`Flujo de caja libre (${s.label})`, ys, [
    { name: 'Flujo operativo', cell: (r) => m(r.cashFlow.ocf) },
    { name: 'Capex total', cell: (r) => m(r.cashFlow.capex) },
    { name: '− Capex de mantenimiento', cell: (r) => m(r.cashFlow.maintenanceCapex) },
    { name: 'Capex de expansión', cell: (r) => m(r.cashFlow.expansionCapex), sub: true },
    { name: '− Pagos en acciones', cell: (r) => m(r.cashFlow.sbc) },
    { name: 'Var. capital de trabajo', cell: (r) => m(r.cashFlow.workingCapitalChange), sub: true },
    { name: 'Flujo libre', cell: (r) => m(r.cashFlow.fcf) },
    { name: 'margen', cell: (r) => pctCell(r.cashFlow.fcfMargin), sub: true },
    { name: 'crecimiento', cell: (r) => pctCell(r.cashFlow.fcfGrowth), sub: true },
    { name: 'Flujo libre por acción (USD)', cell: (r) => d2(r.cashFlow.fcfPerShare) },
  ]);
  const ma = md.allocation;
  const alloc =
    table('% del flujo libre', ys, [
      { name: 'Capex de expansión (crecimiento orgánico)', cell: (r) => pctCell(r.allocation.expansionCapex), median: pctCell(ma.expansionCapex) },
      { name: 'Adquisiciones (crecimiento inorgánico)', cell: (r) => pctCell(r.allocation.acquisitions), median: pctCell(ma.acquisitions) },
      { name: 'Recompras', cell: (r) => pctCell(r.allocation.buybacks), median: pctCell(ma.buybacks) },
      { name: 'Deuda neta amortizada', cell: (r) => pctCell(r.allocation.netDebtRepayment), median: pctCell(ma.netDebtRepayment) },
      { name: 'Dividendos', cell: (r) => pctCell(r.allocation.dividends), median: pctCell(ma.dividends) },
      { name: 'Total', cell: (r) => pctCell(r.allocation.total), median: pctCell(ma.total) },
    ]) + '<p class="muted">La mediana del total es la de los totales de cada año (no la suma de las medianas).</p>';
  const mm = md.management;
  const times = (x: N): string => (x === null ? dash : `${num(x, 1)}×`);
  const mgmt =
    table(`Gestión del capital (${s.label})`, ys, [
      { name: 'Deuda neta (deuda − caja)', cell: (r) => m(r.management.netDebt), median: m(mm.netDebt) },
      { name: 'Deuda neta / EBITDA', cell: (r) => times(r.management.netDebtToEbitda), median: times(mm.netDebtToEbitda) },
      { name: 'Cobertura de intereses (EBIT / intereses)', cell: (r) => times(r.management.interestCoverage), median: times(mm.interestCoverage) },
      { name: 'Pagos en acciones / ganancia neta', cell: (r) => pctCell(r.management.sbcToNetIncome), median: pctCell(mm.sbcToNetIncome) },
      { name: 'Variación de acciones diluidas', cell: (r) => pctCell(r.income.sharesGrowth), median: '' },
    ]) +
    '<p class="muted">Deuda neta negativa = más caja que deuda (sin contar arrendamientos). Variación de acciones positiva = dilución; negativa = las recompras achican la cantidad.</p>';

  const title = `${inf.ticker} · ${inf.name}`;
  return [
    '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">',
    `<title>${esc(title)}</title><link rel="stylesheet" href="/informe.css"></head><body><main>`,
    `<header><h1>${esc(inf.ticker)} <small>${esc(inf.name)}</small></h1><p class="muted">Cierre del ${esc(dmy(inf.asOf))}${inf.inList ? '' : ' · fuera de tu lista'}</p></header>`,
    summary(inf),
    ys.length ? '' : '<p class="warn">La SEC no tiene ejercicios anuales de esta empresa en su formato estándar.</p>',
    ys.length ? section('Resultados', income) : '',
    ys.length ? section('Retorno sobre el capital invertido', returns) : '',
    ys.length ? section('Flujo de caja libre', cash) : '',
    ys.length ? section('¿Dónde fue el flujo libre?', alloc) : '',
    ys.length ? section('Gestión del capital', mgmt) : '',
    dcfSection(inf, s),
    inf.people ? peopleSection(inf.people) : '',
    notes(inf),
    `<footer>${FOOTER}</footer>`,
    '</main></body></html>',
  ].join('');
}

/** Página de error (sin datos variables más que un texto ya escapado). */
export function errorPage(message: string): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Informe</title><link rel="stylesheet" href="/informe.css"></head><body><main><p class="warn">${esc(message)}</p></main></body></html>`;
}

export const INFORME_CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--muted:#6e6e73;--line:#e3e3e6;--card:#f6f6f8;--pos:#0a7d32;--neg:#b42318;--warn:#8a5a00}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--fg:#ececf0;--muted:#9a9aa2;--line:#2c2c31;--card:#1d1d21;--pos:#4cc574;--neg:#ff7a6b;--warn:#e7b44c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:16px}h1{font-size:1.5rem;margin:0}h1 small{font-weight:400;color:var(--muted);font-size:1rem}
.muted{color:var(--muted);font-size:.9rem}.warn{color:var(--warn)}
.card{background:var(--card);border-radius:12px;padding:16px;margin:12px 0 20px}
.kpis{display:flex;flex-wrap:wrap;gap:12px 32px}.kpi span{display:block;color:var(--muted);font-size:.85rem}.kpi b{font-size:1.6rem;font-variant-numeric:tabular-nums}
.kpi.pos b{color:var(--pos)}.kpi.neg b{color:var(--neg)}
details{border-top:1px solid var(--line);padding:8px 0}summary{cursor:pointer;font-weight:600;padding:6px 0}
.scroll{overflow-x:auto;margin:8px 0}table{border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:.85rem;white-space:nowrap}
th,td{padding:4px 10px;text-align:right;border-bottom:1px solid var(--line)}thead th{color:var(--muted);font-weight:600}
tbody th{text-align:left;font-weight:500;position:sticky;left:0;background:var(--bg)}thead th:first-child{text-align:left;position:sticky;left:0;background:var(--bg)}
tr.sub th,tr.sub td{color:var(--muted);font-size:.8rem}tr.sub th{padding-left:22px}
td.med,th.med{border-left:2px solid var(--line);font-weight:600}
td.l{text-align:left}h3{font-size:1rem;margin:16px 0 6px}a{color:inherit}ol.src{font-size:.85rem;color:var(--muted)}
footer{margin-top:24px;color:var(--muted);font-size:.8rem}ul{padding-left:20px}
`;
