/**
 * Equipo directivo en el informe (spec §6.7): compras y ventas de los directivos (formulario 4), cambios en la
 * dirección (8-K, ítem 5.02) y trayectoria (IA, con fuentes). Puro: recibe lo ya bajado y validado por los adaptadores.
 * Sin mirar el futuro: solo presentaciones con fecha anterior a la del informe. Sin juicios: cifras para leer.
 */
import type { ReportConfig } from './config';
import { addDays } from './dates';

/** Una línea de la tabla de acciones (no derivadas) de un formulario 4. */
export interface InsiderTransaction {
  date: string;
  /** código de la SEC: P compra en el mercado, S venta, A otorgada por la empresa, F para impuestos, M ejercicio, G regalo… */
  code: string;
  shares: number;
  /** precio por acción; null si no lo informa */
  price: number | null;
  /** true = adquirió (A), false = se desprendió (D) */
  acquired: boolean;
  /** acciones que le quedan en esa forma de tenencia después de la operación; null si no lo informa */
  ownedAfter: number | null;
  /** forma de tenencia: 'D' directa, 'I:<texto>' indirecta (fideicomiso, familia…) */
  holding: string;
}

export interface InsiderFiling {
  accession: string;
  /** fecha de presentación */
  filed: string;
  ownerCik: string;
  ownerName: string;
  /** cargo como lo escribe la empresa, o "Director" / "Accionista del 10 %" */
  title: string;
  /** casilla 10b5-1: operaciones de un plan programado de antemano */
  plan10b5: boolean;
  transactions: InsiderTransaction[];
}

export interface Amount {
  count: number;
  shares: number;
  /** suma de acciones × precio de las operaciones con precio */
  usd: number;
}

export interface InsiderOwnerRow {
  name: string;
  title: string;
  bought: Amount;
  /** ventas fuera de un plan programado */
  sold: Amount;
  /** ventas de un plan 10b5-1 */
  plannedSold: Amount;
  /** acciones según su último formulario del período (sumando sus formas de tenencia); null si no lo informó */
  owned: number | null;
  lastFiled: string;
}

export interface InsiderSummary {
  /** período [from, to): presentaciones con fecha ≥ from y < to */
  from: string;
  to: string;
  filings: number;
  bought: Amount;
  sold: Amount;
  plannedSold: Amount;
  /** operaciones de compra o venta sin precio (no suman USD) */
  withoutPrice: number;
  /** directivos con formularios en el período, los de más movimiento en USD primero */
  owners: InsiderOwnerRow[];
  ownedTotal: number;
  sharesOutstanding: number | null;
  /** ownedTotal / sharesOutstanding */
  ownedFraction: number | null;
}

const zero = (): Amount => ({ count: 0, shares: 0, usd: 0 });
const addTo = (a: Amount, t: InsiderTransaction): void => {
  a.count++;
  a.shares += t.shares;
  if (t.price !== null) a.usd += t.shares * t.price;
};

/** Período del informe: los `insiderWindowDays` días antes de `asOf`, sin incluirlo. */
export function insiderWindow(asOf: string, cfg: Pick<ReportConfig, 'insiderWindowDays'>): { from: string; to: string } {
  return { from: addDays(asOf, -cfg.insiderWindowDays), to: asOf };
}

export function summarizeInsiders(
  filings: readonly InsiderFiling[],
  asOf: string,
  sharesOutstanding: number | null,
  cfg: Pick<ReportConfig, 'insiderWindowDays'>,
): InsiderSummary {
  const { from, to } = insiderWindow(asOf, cfg);
  const inWindow = filings
    .filter((f) => f.filed >= from && f.filed < to)
    .slice()
    .sort((a, b) => (a.filed === b.filed ? a.accession.localeCompare(b.accession) : a.filed.localeCompare(b.filed)));
  const total = { bought: zero(), sold: zero(), plannedSold: zero() };
  let withoutPrice = 0;
  const byOwner = new Map<string, InsiderOwnerRow & { holdings: Map<string, number> }>();
  for (const f of inWindow) {
    let row = byOwner.get(f.ownerCik);
    if (!row) {
      row = { name: f.ownerName, title: f.title, bought: zero(), sold: zero(), plannedSold: zero(), owned: null, lastFiled: f.filed, holdings: new Map() };
      byOwner.set(f.ownerCik, row);
    }
    row.name = f.ownerName;
    row.title = f.title;
    row.lastFiled = f.filed;
    for (const t of f.transactions) {
      // las tenencias se siguen con cualquier operación (también las otorgadas o las de impuestos)
      if (t.ownedAfter !== null) row.holdings.set(t.holding, t.ownedAfter);
      if (t.date < from || t.date >= to) continue;
      const buy = t.code === 'P' && t.acquired;
      const sell = t.code === 'S' && !t.acquired;
      if (!buy && !sell) continue;
      if (t.price === null) withoutPrice++;
      const own = buy ? row.bought : f.plan10b5 ? row.plannedSold : row.sold;
      const tot = buy ? total.bought : f.plan10b5 ? total.plannedSold : total.sold;
      addTo(own, t);
      addTo(tot, t);
    }
  }
  const owners: InsiderOwnerRow[] = [...byOwner.values()].map(({ holdings, ...r }) => ({
    ...r,
    owned: holdings.size ? [...holdings.values()].reduce((s, x) => s + x, 0) : null,
  }));
  const activity = (r: InsiderOwnerRow): number => r.bought.usd + r.sold.usd + r.plannedSold.usd;
  owners.sort((a, b) => activity(b) - activity(a) || (b.owned ?? 0) - (a.owned ?? 0) || a.name.localeCompare(b.name));
  const ownedTotal = owners.reduce((s, r) => s + (r.owned ?? 0), 0);
  return {
    from,
    to,
    filings: inWindow.length,
    ...total,
    withoutPrice,
    owners,
    ownedTotal,
    sharesOutstanding,
    ownedFraction: sharesOutstanding !== null && sharesOutstanding > 0 ? ownedTotal / sharesOutstanding : null,
  };
}

/** Una presentación 8-K del listado de la SEC. */
export interface CurrentReport {
  filed: string;
  /** ítems del 8-K, p. ej. ['5.02', '9.01'] */
  items: string[];
  url: string;
}

/** 8-K del período con alguno de los ítems de `leadershipItems` (altas, bajas y remuneración de directivos), del más nuevo al más viejo. */
export function leadershipChanges(reports: readonly CurrentReport[], asOf: string, cfg: Pick<ReportConfig, 'insiderWindowDays' | 'leadershipItems'>): CurrentReport[] {
  const { from, to } = insiderWindow(asOf, cfg);
  return reports
    .filter((r) => r.filed >= from && r.filed < to && r.items.some((i) => cfg.leadershipItems.includes(i)))
    .slice()
    .sort((a, b) => b.filed.localeCompare(a.filed));
}

/** Trayectoria del CEO y del director financiero, escrita por IA (spec §6.7.3). */
export interface LeadershipProfile {
  /** día en que se generó */
  generated: string;
  model: string;
  text: string;
  /** páginas que el modelo abrió o encontró en la búsqueda (de la respuesta de la herramienta, no del texto) */
  sources: { title: string; url: string }[];
}

/** ¿Sirve la trayectoria del informe anterior? (la trayectoria cambia poco: ahorra cupo de la IA) */
export function profileIsFresh(p: LeadershipProfile | undefined, asOf: string, cfg: Pick<ReportConfig, 'profileMaxAgeDays'>): p is LeadershipProfile {
  return p !== undefined && p.generated <= asOf && p.generated > addDays(asOf, -cfg.profileMaxAgeDays);
}

/** Lo que se pudo o no se pudo conseguir de cada parte (si una falla, las otras salen igual). */
export type Part<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface People {
  insiders: Part<InsiderSummary>;
  leadership: Part<CurrentReport[]>;
  profile: Part<LeadershipProfile>;
}

/** Lo bajado por los adaptadores, antes de las cuentas. */
export interface PeopleData {
  insiders: Part<InsiderFiling[]>;
  reports: Part<CurrentReport[]>;
  profile: Part<LeadershipProfile>;
}

export function buildPeople(data: PeopleData, asOf: string, sharesOutstanding: number | null, cfg: Pick<ReportConfig, 'insiderWindowDays' | 'leadershipItems'>): People {
  return {
    insiders: data.insiders.ok ? { ok: true, value: summarizeInsiders(data.insiders.value, asOf, sharesOutstanding, cfg) } : data.insiders,
    leadership: data.reports.ok ? { ok: true, value: leadershipChanges(data.reports.value, asOf, cfg) } : data.reports,
    profile: data.profile,
  };
}
