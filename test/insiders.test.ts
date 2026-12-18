import { describe, expect, it } from 'vitest';
import { REPORT_CONFIG } from '../src/core/config';
import { insiderWindow, leadershipChanges, profileIsFresh, summarizeInsiders, type InsiderFiling, type InsiderTransaction } from '../src/core/insiders';

const AS_OF = '2026-12-16';
const tx = (over: Partial<InsiderTransaction> = {}): InsiderTransaction => ({
  date: '2026-10-01',
  code: 'S',
  shares: 100,
  price: 500,
  acquired: false,
  ownedAfter: 1000,
  holding: 'D',
  ...over,
});
let n = 0;
const filing = (over: Partial<InsiderFiling> = {}): InsiderFiling => ({
  accession: `acc-${String(++n).padStart(4, '0')}`,
  filed: '2026-10-03',
  ownerCik: '1',
  ownerName: 'Persona Uno',
  title: 'CEO',
  plan10b5: false,
  transactions: [tx()],
  ...over,
});
const sum = (fs: InsiderFiling[], shares: number | null = 10_000) => summarizeInsiders(fs, AS_OF, shares, REPORT_CONFIG);

describe('compras y ventas de los directivos (formulario 4, §6.7.1)', () => {
  it('período: los 365 días antes del informe, sin incluir el día del informe', () => {
    expect(insiderWindow(AS_OF, REPORT_CONFIG)).toEqual({ from: '2025-12-16', to: AS_OF });
  });

  it('solo compras (P) y ventas (S) en el mercado; lo otorgado, impuestos, ejercicios y regalos no cuentan', () => {
    const s = sum([
      filing({
        transactions: [
          tx({ code: 'P', acquired: true, shares: 10, price: 400 }),
          tx({ code: 'S', shares: 30, price: 500 }),
          tx({ code: 'A', acquired: true, shares: 999, price: 0 }),
          tx({ code: 'F', shares: 50, price: 500 }),
          tx({ code: 'M', acquired: true, shares: 70, price: 100 }),
          tx({ code: 'G', shares: 5, price: null }),
        ],
      }),
    ]);
    expect(s.bought).toEqual({ count: 1, shares: 10, usd: 4000 });
    expect(s.sold).toEqual({ count: 1, shares: 30, usd: 15000 });
    expect(s.plannedSold).toEqual({ count: 0, shares: 0, usd: 0 });
  });

  it('ventas de un plan programado (10b5-1): aparte', () => {
    const s = sum([filing({ plan10b5: true }), filing({ transactions: [tx({ shares: 20 })] })]);
    expect(s.plannedSold).toEqual({ count: 1, shares: 100, usd: 50000 });
    expect(s.sold).toEqual({ count: 1, shares: 20, usd: 10000 });
    expect(s.owners[0]?.plannedSold.usd).toBe(50000);
  });

  it('sin mirar el futuro: presentaciones del día del informe o después no cuentan; tampoco las de hace más de un año', () => {
    const s = sum([
      filing({ filed: AS_OF, transactions: [tx({ date: AS_OF, shares: 9e9 })] }),
      filing({ filed: '2027-01-10', transactions: [tx({ date: '2027-01-05', shares: 9e9 })] }),
      filing({ filed: '2025-12-15', transactions: [tx({ date: '2025-12-12', shares: 9e9 })] }),
      filing({ filed: '2025-12-16', transactions: [tx({ date: '2025-12-16', shares: 7 })] }),
    ]);
    expect(s.filings).toBe(1);
    expect(s.sold.shares).toBe(7);
  });

  it('operación vieja informada tarde (presentada en el período, hecha antes): no suma, pero sí actualiza la tenencia', () => {
    const s = sum([filing({ filed: '2026-01-10', transactions: [tx({ date: '2025-11-01', ownedAfter: 333 })] })]);
    expect(s.sold.count).toBe(0);
    expect(s.owners[0]?.owned).toBe(333);
  });

  it('tenencia: la última de cada forma (directa e indirectas), sumadas; null si nunca la informó', () => {
    const s = sum([
      filing({ filed: '2026-03-01', transactions: [tx({ ownedAfter: 1000 }), tx({ holding: 'I:fideicomiso', ownedAfter: 50 })] }),
      filing({ filed: '2026-06-01', transactions: [tx({ ownedAfter: 900 })] }),
      filing({ ownerCik: '2', ownerName: 'Persona Dos', title: 'Director', transactions: [tx({ ownedAfter: null })] }),
    ]);
    const uno = s.owners.find((o) => o.name === 'Persona Uno');
    expect(uno?.owned).toBe(950);
    expect(s.owners.find((o) => o.name === 'Persona Dos')?.owned).toBeNull();
    expect(s.ownedTotal).toBe(950);
    expect(s.ownedFraction).toBeCloseTo(950 / 10_000, 12);
    expect(sum([filing()], null).ownedFraction).toBeNull();
    expect(sum([filing()], 0).ownedFraction).toBeNull();
  });

  it('el orden de las presentaciones en la entrada no cambia la tenencia final', () => {
    const a = filing({ filed: '2026-03-01', transactions: [tx({ ownedAfter: 1000 })] });
    const b = filing({ filed: '2026-06-01', transactions: [tx({ ownedAfter: 900 })] });
    expect(sum([b, a]).owners[0]?.owned).toBe(900);
  });

  it('sin precio: cuenta la operación y las acciones, no los USD, y lo informa', () => {
    const s = sum([filing({ transactions: [tx({ price: null })] })]);
    expect(s.sold).toEqual({ count: 1, shares: 100, usd: 0 });
    expect(s.withoutPrice).toBe(1);
  });

  it('directivos ordenados por movimiento en USD; nombre y cargo del último formulario', () => {
    const s = sum([
      filing({ ownerCik: '1', transactions: [tx({ shares: 1 })] }),
      filing({ ownerCik: '2', ownerName: 'Grande', transactions: [tx({ shares: 1000 })] }),
      filing({ ownerCik: '1', filed: '2026-11-01', title: 'Presidente y CEO', transactions: [] }),
    ]);
    expect(s.owners.map((o) => o.name)).toEqual(['Grande', 'Persona Uno']);
    expect(s.owners[1]?.title).toBe('Presidente y CEO');
    expect(s.owners[1]?.lastFiled).toBe('2026-11-01');
  });

  it('sin formularios: todo en cero, sin directivos', () => {
    const s = sum([]);
    expect([s.filings, s.owners.length, s.ownedTotal, s.ownedFraction]).toEqual([0, 0, 0, 0]);
  });
});

describe('cambios en la dirección (8-K ítem 5.02, §6.7.2)', () => {
  const r = (filed: string, items: string[]) => ({ filed, items, url: `https://www.sec.gov/x/${filed}.htm` });
  it('solo los del ítem 5.02 del período, del más nuevo al más viejo', () => {
    const out = leadershipChanges([r('2026-05-14', ['5.02', '9.01']), r('2026-10-28', ['2.02', '9.01']), r('2026-11-05', ['5.02']), r('2025-12-01', ['5.02']), r(AS_OF, ['5.02'])], AS_OF, REPORT_CONFIG);
    expect(out.map((x) => x.filed)).toEqual(['2026-11-05', '2026-05-14']);
  });
});

describe('trayectoria escrita por IA: se reutiliza si es reciente (§6.7.3)', () => {
  const p = (generated: string) => ({ generated, model: 'm', text: 't', sources: [] });
  it('menos de 90 días: sirve; 90 o más, o del futuro: no', () => {
    expect(profileIsFresh(p('2026-10-01'), AS_OF, REPORT_CONFIG)).toBe(true);
    expect(profileIsFresh(p('2026-09-17'), AS_OF, REPORT_CONFIG)).toBe(false);
    expect(profileIsFresh(p('2026-09-18'), AS_OF, REPORT_CONFIG)).toBe(true);
    expect(profileIsFresh(p('2026-12-20'), AS_OF, REPORT_CONFIG)).toBe(false);
    expect(profileIsFresh(undefined, AS_OF, REPORT_CONFIG)).toBe(false);
  });
});
