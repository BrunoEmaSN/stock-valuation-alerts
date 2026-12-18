import { describe, expect, it } from 'vitest';
import { VALUATION_CONFIG, VALUATION_CONFIG_PREFIX, configVersion, type ValuationConfig } from '../src/core/config';
import { addDays } from '../src/core/dates';
import { knownBefore, type Fact } from '../src/core/valuation/facts';
import { dcfValue, intrinsicValue, type IntrinsicInput, type IntrinsicResult, type IntrinsicValue } from '../src/core/valuation/intrinsic';
import { evaluationSchema } from '../src/adapters/state/schemas';
import { compactLine, detailText, fullBlock, intrinsicFlagText, intrinsicLines } from '../src/core/alerts/format';
import { evaluate, type EvaluateInput } from '../src/core/valuation/evaluate';
import { asFacts, entry, makeCloses, makeFacts, type CompanySpec } from './valuation.fixtures';

const TODAY = '2026-12-15';
/**
 * Estos tests fijan la mecánica con el capital invertido que resta la caja y la reinversión sin adquisiciones (la
 * definición anterior, que sigue siendo una opción). El modo del curso (el de VALUATION_CONFIG) se prueba aparte.
 */
const CFG: ValuationConfig = { ...VALUATION_CONFIG, intrinsic: { ...VALUATION_CONFIG.intrinsic, reinvestmentIncludesAcquisitions: false, investedCapitalDeducts: 'cash' } };
const IC = CFG.intrinsic;

/**
 * Empresa sintética (por año): ganancia 100, resultado operativo 150, impuestos 21 %, amortizaciones 20, flujo operativo
 * 120, capex 50, pagos en acciones 10; capital de trabajo +5 cobrar, +2 inventarios, +3 pagar (Δ = 4); deuda 200,
 * arrendamientos 40 + 10, patrimonio 500, caja 50.
 * ⇒ FCF₀ = 120 − 20 − 10 = 90 · NOPAT = 118,5 · reinversión = 50 − 20 + 4 = 34 · capital invertido = 700 · g₁ = 34/700.
 */
const base: CompanySpec = {
  from: 2013,
  to: 2026,
  netIncome: () => 100,
  capex: () => 50,
  extraFlows: {
    ShareBasedCompensation: () => 10,
    IncreaseDecreaseInAccountsReceivable: () => 5,
    IncreaseDecreaseInInventories: () => 2,
    IncreaseDecreaseInAccountsPayable: () => 3,
  },
  extraInstants: { OperatingLeaseLiabilityNoncurrent: () => 40, OperatingLeaseLiabilityCurrent: () => 10 },
};
const G = 34 / 700;

const run = (spec: Partial<CompanySpec> = {}, over: Partial<IntrinsicInput> = {}, cfg: ValuationConfig = CFG): IntrinsicResult =>
  intrinsicValue({ known: knownBefore(asFacts(makeFacts({ ...base, ...spec })), TODAY), price: 150, marketCap: 1500, riskFree: 0.045, riskPremium: 0.03, ...over }, cfg);

function ok(r: IntrinsicResult): IntrinsicValue {
  if (!r.ok) throw new Error(`se esperaba valor y dio ${JSON.stringify(r.reason)}`);
  return r.value;
}
const kinds = (r: IntrinsicResult): string[] => (r.ok ? r.value.flags : r.flags).map((f) => f.kind);
const withIc = (over: Partial<ValuationConfig['intrinsic']>): ValuationConfig => ({ ...CFG, intrinsic: { ...IC, ...over } });

describe('DCF en dos etapas', () => {
  it('con g₁ = g_T coincide con Gordon: F·(1+g)/(r − g)', () => {
    expect(dcfValue(100, 0.025, 0.075, 0.025, 10)).toBeCloseTo((100 * 1.025) / 0.05, 9);
    expect(dcfValue(100, 0.025, 0.075, 0.025, 1)).toBeCloseTo((100 * 1.025) / 0.05, 9);
  });

  it('suma explícita: 2 años al 10 % y perpetuidad al 2 %, r = 8 %', () => {
    const f1 = 110;
    const f2 = 121;
    const expected = f1 / 1.08 + f2 / 1.08 ** 2 + (f2 * 1.02) / 0.06 / 1.08 ** 2;
    expect(dcfValue(100, 0.1, 0.08, 0.02, 2)).toBeCloseTo(expected, 9);
  });

  it('error explícito si r ≤ g_T', () => {
    expect(() => dcfValue(100, 0.05, 0.025, 0.025, 10)).toThrow(/mayor que el crecimiento perpetuo/);
    expect(() => dcfValue(100, 0.05, 0.02, 0.025, 10)).toThrow();
  });
});

describe('valor intrínseco (§3.4)', () => {
  it('caso completo: flujo, crecimiento, valor por unidad, margen y sensibilidad', () => {
    const v = ok(run());
    expect(v.fcf0).toBeCloseTo(90, 9);
    expect(v.maintenanceCapex).toBeCloseTo(20, 9);
    expect(v.expansionCapex).toBeCloseTo(30, 9);
    // últimos 5 ejercicios presentados antes de hoy (el de 2026 se presenta en 2027)
    expect(v.years.map((y) => y.end)).toEqual(['2021-12-31', '2022-12-31', '2023-12-31', '2024-12-31', '2025-12-31']);
    const y = v.years[0]!;
    expect(y.nopat).toBeCloseTo(118.5, 9);
    expect(y.reinvestment).toBeCloseTo(34, 9);
    expect(y.investedCapital).toBeCloseTo(700, 9);
    expect(y.roic).toBeCloseTo(118.5 / 700, 9);
    expect(y.reinvestmentRate).toBeCloseTo(34 / 118.5, 9);
    expect(v.growth).toBeCloseTo(G, 9);
    expect(v.discountRate).toBeCloseTo(0.075, 12);
    const equity = dcfValue(90, G, 0.075, 0.025, 10);
    expect(v.equityValue).toBeCloseTo(equity, 6);
    // 10 unidades (capitalización 1500 / precio 150)
    expect(v.perUnit).toBeCloseTo(equity / 10, 6);
    expect(v.margin).toBeCloseTo((equity / 10 - 150) / (equity / 10), 9);
    expect(v.sensitivity.growth).toBeCloseTo(G - 0.03, 12);
    expect(v.sensitivity.perUnit).toBeCloseTo(dcfValue(90, G - 0.03, 0.075, 0.025, 10) / 10, 6);
    expect(v.sensitivity.perUnit).toBeLessThan(v.perUnit);
    expect(v.flags).toEqual([]);
  });

  it('precio por encima del valor: margen negativo', () => {
    const v = ok(run({}, { price: 5000, marketCap: 50_000 }));
    expect(v.margin).toBeLessThan(0);
    expect(v.margin).toBeCloseTo(1 - 50_000 / v.equityValue, 9);
  });

  it('mantenimiento = amortizaciones con tope en el capex total', () => {
    // capex 15 < amortizaciones 20: todo el capex es mantenimiento, expansión 0
    const v = ok(run({ capex: () => 15 }));
    expect(v.maintenanceCapex).toBeCloseTo(15, 9);
    expect(v.expansionCapex).toBeCloseTo(0, 9);
    expect(v.fcf0).toBeCloseTo(120 - 15 - 10, 9);
  });

  it('sin amortizaciones: se resta todo el capex y va la alerta', () => {
    const r = run({ omit: ['DepreciationDepletionAndAmortization'] });
    expect(kinds(r)).toContain('no_da');
    // sin amortizaciones tampoco hay reinversión: ningún ejercicio válido
    expect(r).toMatchObject({ ok: false, reason: { kind: 'few_growth_years', valid: 0 } });
  });

  it('sin pagos en acciones: no se restan y va la alerta', () => {
    const r = run({ omit: ['ShareBasedCompensation'] });
    const v = ok(r);
    expect(v.fcf0).toBeCloseTo(100, 9);
    expect(kinds(r)).toEqual(['no_sbc']);
  });

  it('sin capital de trabajo: reinversión sin él y alerta con los ejercicios afectados', () => {
    const r = run({ extraFlows: { ShareBasedCompensation: () => 10, IncreaseDecreaseInInventories: () => 2 } });
    const v = ok(r);
    expect(v.growth).toBeCloseTo(30 / 700, 9);
    expect(r.ok && r.value.flags).toEqual([{ kind: 'no_working_capital', years: 5 }]);
  });

  it('inventarios opcionales (empresas sin inventario)', () => {
    const v = ok(run({ extraFlows: { ShareBasedCompensation: () => 10, IncreaseDecreaseInAccountsReceivable: () => 5, IncreaseDecreaseInAccountsPayable: () => 3 } }));
    expect(v.growth).toBeCloseTo(32 / 700, 9);
    expect(v.flags).toEqual([]);
  });

  it('IFRS: cobrar e inventarios vienen como "disminución (aumento)" y se les da vuelta el signo', () => {
    const v = ok(
      run({
        extraFlows: {
          AdjustmentsForSharebasedPayments: () => 10,
          AdjustmentsForDecreaseIncreaseInTradeAndOtherReceivables: () => -5,
          AdjustmentsForDecreaseIncreaseInInventories: () => -2,
          AdjustmentsForIncreaseDecreaseInTradeAndOtherPayables: () => 3,
        },
      }),
    );
    expect(v.growth).toBeCloseTo(G, 9);
    expect(v.fcf0).toBeCloseTo(90, 9);
  });

  it('sin arrendamientos: capital invertido sin ellos, sin alerta', () => {
    const v = ok(run({ extraInstants: {} }));
    expect(v.years[0]!.investedCapital).toBeCloseTo(650, 9);
    expect(v.growth).toBeCloseTo(34 / 650, 9);
    expect(v.flags).toEqual([]);
  });

  it('impuestos fuera de [0 %, 45 %]: se usa 21 % y va la alerta; en el borde, la tasa real', () => {
    // tasa 60 % todos los años
    const r = run({ pretax: () => 100, tax: () => 60 });
    expect(ok(r).years[0]!.nopat).toBeCloseTo(150 * 0.79, 9);
    expect(kinds(r)).toEqual(['tax_fallback']);
    expect(r.ok && r.value.flags[0]).toEqual({ kind: 'tax_fallback', years: 5 });
    // tasa justo 45 %: se usa
    const edge = ok(run({ pretax: () => 100, tax: () => 45 }));
    expect(edge.years[0]!.nopat).toBeCloseTo(150 * 0.55, 9);
    expect(edge.flags).toEqual([]);
    // resultado antes de impuestos ≤ 0: respaldo
    expect(kinds(run({ pretax: () => -10, tax: () => 1 }))).toEqual(['tax_fallback']);
  });

  it('crecimiento acotado a [0 %, 30 %], con alerta', () => {
    // capex 500 ⇒ reinversión 484 / 700 ≈ 69 %
    const hi = run({ capex: () => 500 });
    expect(ok(hi).growth).toBe(IC.growthCap);
    expect(ok(hi).growthRaw).toBeCloseTo(484 / 700, 9);
    expect(kinds(hi)).toEqual(['growth_clamped']);
    // capex 5 < amortizaciones ⇒ reinversión negativa ⇒ 0
    const lo = run({ capex: () => 5 });
    expect(ok(lo).growth).toBe(IC.growthFloor);
    expect(ok(lo).growthRaw).toBeLessThan(0);
    // sensibilidad con piso
    expect(ok(lo).sensitivity.growth).toBe(IC.growthFloor);
    // el tope es un parámetro
    expect(ok(run({ capex: () => 500 }, {}, withIc({ growthCap: 0.2 }))).growth).toBe(0.2);
  });

  it('la diferencia de la sensibilidad es un parámetro', () => {
    expect(ok(run({}, {}, withIc({ sensitivityDelta: 0.01 }))).sensitivity.growth).toBeCloseTo(G - 0.01, 12);
  });

  it('crecimiento = mediana de los productos por ejercicio, no el producto de las medianas', () => {
    // capex y patrimonio cambian por año: cada ejercicio da otro (reinversión/NOPAT)×ROIC
    const capex: Record<number, number> = { 2021: 120, 2022: 40, 2023: 90, 2024: 30, 2025: 60 };
    const equity: Record<number, number> = { 2021: 900, 2022: 300, 2023: 400, 2024: 600, 2025: 1500 };
    const v = ok(run({ capex: (y) => capex[y] ?? 50, equity: (y) => equity[y] ?? 500 }));
    const gs = [2021, 2022, 2023, 2024, 2025].map((y) => (capex[y]! - 20 + 4) / (200 + 50 + equity[y]! - 50));
    const sorted = [...gs].sort((a, b) => a - b);
    expect(v.growthRaw).toBeCloseTo(sorted[2]!, 12);
    expect(v.growthRaw).not.toBeCloseTo(v.medianReinvestmentRate * v.medianRoic, 3);
  });

  it('ejercicios con NOPAT o capital invertido ≤ 0 quedan fuera; menos de 3 válidos = sin valor', () => {
    // patrimonio muy negativo los 3 últimos años: capital invertido < 0
    const r = run({ equity: (y) => (y >= 2023 ? -2000 : 500) });
    expect(r).toMatchObject({ ok: false, reason: { kind: 'few_growth_years', valid: 2, min: 3 } });
    // con 3 válidos alcanza
    expect(run({ equity: (y) => (y >= 2024 ? -2000 : 500) }).ok).toBe(true);
    // resultado operativo negativo
    expect(run({ operatingIncome: () => -50 })).toMatchObject({ ok: false, reason: { kind: 'few_growth_years', valid: 0 } });
  });

  it('empresa con historia corta: menos de 3 ejercicios presentados = sin valor', () => {
    expect(run({ from: 2024 })).toMatchObject({ ok: false, reason: { kind: 'few_growth_years', valid: 2 } });
    expect(ok(run({ from: 2023 })).years).toHaveLength(3);
  });

  it('flujo libre ≤ 0 = sin valor', () => {
    expect(run({ ocf: () => 30 })).toMatchObject({ ok: false, reason: { kind: 'non_positive_fcf', fcf: 0 } });
    expect(run({ ocf: () => 10 })).toMatchObject({ ok: false, reason: { kind: 'non_positive_fcf' } });
  });

  it('sin flujo operativo o sin capex = sin valor', () => {
    expect(run({ omit: ['NetCashProvidedByUsedInOperatingActivities'] })).toMatchObject({ ok: false, reason: { kind: 'missing_cash_flow' } });
    expect(run({ omit: ['PaymentsToAcquirePropertyPlantAndEquipment'] })).toMatchObject({ ok: false, reason: { kind: 'missing_cash_flow' } });
  });

  it('flujo operativo y capex de períodos distintos = sin valor (no se mezclan)', () => {
    const f = makeFacts(base);
    // el capex dejó de informarse en los trimestrales de 2026: su último dato es el anual 2025
    f['PaymentsToAcquirePropertyPlantAndEquipment'] = f['PaymentsToAcquirePropertyPlantAndEquipment']!.filter((x) => x.end <= '2025-12-31');
    const r = intrinsicValue({ known: knownBefore(asFacts(f), TODAY), price: 150, marketCap: 1500, riskFree: 0.045, riskPremium: 0.03 }, CFG);
    expect(r).toMatchObject({ ok: false, reason: { kind: 'missing_cash_flow' } });
  });

  it('tasa: sin bono = sin valor; r ≤ g_T = sin valor', () => {
    expect(run({}, { riskFree: null })).toMatchObject({ ok: false, reason: { kind: 'no_rate' } });
    expect(run({}, { riskFree: 0.02, riskPremium: 0.005 })).toMatchObject({ ok: false, reason: { kind: 'rate_below_terminal', terminal: 0.025 } });
    expect(run({}, { riskFree: 0.02, riskPremium: 0.004 }).ok).toBe(false);
    expect(run({}, { riskFree: 0.02, riskPremium: 0.006 }).ok).toBe(true);
  });

  it('solo anual (20-F): usa el último anual', () => {
    const v = ok(run({ reporting: 'annual' }));
    expect(v.fcf0).toBeCloseTo(90, 9);
    expect(v.years).toHaveLength(5);
  });

  it('sin mirar el futuro: cifras basura presentadas después de hoy no cambian nada', () => {
    const clean = makeFacts(base);
    const dirty = makeFacts(base);
    const garbage = (tag: string, start: string | undefined, end: string, val: number): Fact => ({
      ...(start ? { start } : {}),
      end,
      val,
      form: '10-K/A',
      filed: addDays(TODAY, 1),
    });
    // reexpresiones absurdas de ejercicios pasados y un ejercicio "futuro"
    for (const tag of ['NetCashProvidedByUsedInOperatingActivities', 'PaymentsToAcquirePropertyPlantAndEquipment', 'OperatingIncomeLoss', 'ShareBasedCompensation']) {
      for (const y of [2023, 2024, 2025, 2026]) dirty[tag]!.push(garbage(tag, `${y}-01-01`, `${y}-12-31`, 1e9));
    }
    dirty['StockholdersEquity']!.push(garbage('StockholdersEquity', undefined, '2025-12-31', -1e9));
    const input = (f: Record<string, Fact[]>): IntrinsicInput => ({ known: knownBefore(asFacts(f), TODAY), price: 150, marketCap: 1500, riskFree: 0.045, riskPremium: 0.03 });
    expect(intrinsicValue(input(dirty), CFG)).toEqual(intrinsicValue(input(clean), CFG));
  });
});

describe('valor intrínseco en la evaluación, el estado y los mensajes', () => {
  const AS_OF = '2026-12-16';
  const evalInput = (over: Partial<EvaluateInput> = {}): EvaluateInput => ({
    entry: entry(),
    facts: asFacts(makeFacts(base)),
    prices: { closes: makeCloses(AS_OF, 120, (_d, i) => 100 + i, TODAY, 150), splits: [] },
    riskFree: 0.045,
    asOf: AS_OF,
    ...over,
  });

  it('evaluate lo calcula con las cifras de hoy y el precio de hoy', () => {
    const ev = evaluate(evalInput(), CFG);
    expect(ev.intrinsic).toEqual(run());
  });

  it('usa la prima de riesgo de cada empresa', () => {
    const ev = evaluate(evalInput({ entry: entry({ riskPremium: 0.05 }) }), CFG);
    expect(ev.intrinsic?.ok && ev.intrinsic.value.discountRate).toBeCloseTo(0.095, 12);
  });

  it('es solo contexto: no cambia la categoría ni el percentil', () => {
    const a = evaluate(evalInput(), CFG);
    const b = evaluate(evalInput(), withIc({ growthCap: 0.01, terminalGrowth: 0, sensitivityDelta: 0.1 }));
    expect(b.intrinsic).not.toEqual(a.intrinsic);
    expect([b.verdict, b.percentile, b.current]).toEqual([a.verdict, a.percentile, a.current]);
  });

  it('cambiar un parámetro del valor intrínseco cambia la versión de la configuración', () => {
    expect(evaluate(evalInput(), withIc({ sensitivityDelta: 0.02 })).configVersion).not.toBe(evaluate(evalInput(), CFG).configVersion);
  });

  it('ausente si no hay precio de hoy; con motivo si no se puede calcular', () => {
    expect(evaluate(evalInput({ prices: { closes: [], splits: [] } }), CFG).intrinsic).toBeUndefined();
    expect(evaluate(evalInput({ riskFree: null }), CFG).intrinsic).toMatchObject({ ok: false, reason: { kind: 'no_rate' } });
  });

  it('el estado lo guarda y lo valida (con valor, sin valor y fichas viejas sin él)', () => {
    const withValue = evaluate(evalInput(), CFG);
    const noValue = evaluate(evalInput({ facts: asFacts(makeFacts({ ...base, ocf: () => 10 })) }), CFG);
    expect(noValue.intrinsic?.ok).toBe(false);
    for (const ev of [withValue, noValue]) expect(evaluationSchema.parse(JSON.parse(JSON.stringify(ev)))).toEqual(ev);
    const { intrinsic: _drop, ...old } = withValue;
    expect(evaluationSchema.parse(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(() => evaluationSchema.parse({ ...withValue, intrinsic: { ok: true, value: { perUnit: 'mucho' } } })).toThrow();
  });

  it('mensaje: valor, margen, sensibilidad, crecimiento y tasa en dos líneas', () => {
    const lines = intrinsicLines(run());
    expect(lines).toHaveLength(2);
    const v = ok(run());
    expect(lines[0]).toMatch(/^Valor intrínseco: <b>USD [\d.]+,\d\d<\/b> \(margen [+−-]?\d+ %\) · con 3 pts menos de crecimiento: USD [\d.]+,\d\d$/);
    expect(lines[0]).toContain(`margen ${v.margin > 0 ? '+' : ''}${Math.round(v.margin * 100)} %`);
    expect(lines[1]).toBe('Crecimiento 10 años: 4,9 % (mediana de 5 años; reinversión 29 %, ROIC 17 %) · tasa 7,5 %');
  });

  it('mensaje: crecimiento recortado y sensibilidad omitida si ya está en el piso', () => {
    const hi = intrinsicLines(run({ capex: () => 500 }));
    expect(hi[1]).toContain('Crecimiento 10 años: 30,0 %, recortado desde 69,1 %');
    const lo = intrinsicLines(run({ capex: () => 5 }));
    expect(lo[0]).not.toContain('pts menos');
    expect(lo[1]).toMatch(/^Crecimiento 10 años: 0,0 %, recortado desde −?-?\d/);
  });

  it('mensaje: sin valor, con el motivo; las demás alertas del cálculo no se muestran', () => {
    expect(intrinsicLines(run({ ocf: () => 10 }))).toEqual(['Valor intrínseco: sin valor (flujo de caja libre ≤ 0)']);
    expect(intrinsicLines(run({}, { riskFree: null }))).toEqual(['Valor intrínseco: sin valor (sin tasa del bono a 10 años)']);
    expect(intrinsicLines(run({ from: 2024 }))).toEqual(['Valor intrínseco: sin valor (2 ejercicios válidos para estimar el crecimiento (mínimo 3))']);
    const noSbc = intrinsicLines(run({ omit: ['ShareBasedCompensation'] }));
    expect(noSbc.join('\n')).not.toMatch(/acciones|⚠️/);
    expect(intrinsicLines(undefined)).toEqual([]);
  });

  it('bloque completo, detalle del botón y línea compacta lo incluyen', () => {
    const ev = evaluate(evalInput(), CFG);
    const e = entry();
    expect(fullBlock(e, ev, undefined, false)).toContain('Valor intrínseco: <b>USD');
    expect(detailText(e, ev)).toContain('Crecimiento 10 años:');
    expect(compactLine(e, ev, false, true)).toMatch(/ · margen [+−-]?\d+ %$/);
    expect(compactLine(e, { ...ev, intrinsic: undefined }, false, true)).not.toContain('margen');
    expect(compactLine(e, ev, false, false)).not.toContain('margen');
  });
});

describe('modo del curso: capital invertido sin restar la caja y reinversión con adquisiciones (§3.4.4)', () => {
  const COURSE = VALUATION_CONFIG;
  // deuda 200 + arrendamientos 50 + patrimonio 500 = 750; NOPAT 118,5; reinversión orgánica 34
  const course = (spec: Partial<CompanySpec> = {}) => run(spec, {}, COURSE);
  const withCourse = (over: Partial<ValuationConfig['intrinsic']>): ValuationConfig => ({ ...COURSE, intrinsic: { ...COURSE.intrinsic, ...over } });
  const flows = (extra: Record<string, (y: number) => number>) => ({ extraFlows: { ...base.extraFlows, ...extra } });
  const instants = (extra: Record<string, (y: number) => number>) => ({ extraInstants: { ...base.extraInstants, ...extra } });

  it('es el modo de VALUATION_CONFIG (lo decidió Bruno el 2026-12-18)', () => {
    expect(COURSE.intrinsic.reinvestmentIncludesAcquisitions).toBe(true);
    expect(COURSE.intrinsic.investedCapitalDeducts).toBe('marketable_securities');
  });

  it('el capital invertido resta solo los valores negociables corrientes; la caja queda adentro', () => {
    const v = ok(course({ ...flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: () => 0 }), ...instants({ MarketableSecuritiesCurrent: () => 30 }) }));
    expect(v.years.every((y) => y.investedCapital === 720)).toBe(true);
    expect(v.growthRaw).toBeCloseTo(34 / 720, 12);
    // otro concepto (Microsoft): inversiones de corto plazo
    const msft = ok(course({ ...flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: () => 0 }), ...instants({ ShortTermInvestments: () => 100 }) }));
    expect(msft.years[0]?.investedCapital).toBe(650);
    // sin valores negociables informados: no resta nada (y la caja no hace falta)
    const none = ok(course({ cash: null, ...flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: () => 0 }) }));
    expect(none.years[0]?.investedCapital).toBe(750);
  });

  it('la reinversión suma las adquisiciones', () => {
    const v = ok(course(flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: () => 20 })));
    expect(v.years.every((y) => y.reinvestment === 54)).toBe(true);
    expect(v.growthRaw).toBeCloseTo(54 / 750, 12);
    expect(v.flags.map((f) => f.kind)).not.toContain('no_acquisitions');
    // un año grande (como Whole Foods en Amazon) mueve poco la mediana de 5
    const lumpy = ok(course(flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: (y) => (y === 2024 ? 500 : 20) })));
    expect(lumpy.growthRaw).toBeCloseTo(54 / 750, 12);
  });

  it('sin adquisiciones informadas: van como 0 y se avisa en cuántos ejercicios', () => {
    const v = ok(course());
    expect(v.growthRaw).toBeCloseTo(34 / 750, 12);
    expect(v.flags).toContainEqual({ kind: 'no_acquisitions', years: 5 });
    const some = ok(course(flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: (y) => (y >= 2024 ? 20 : Number.NaN) })));
    expect(some.flags).toContainEqual({ kind: 'no_acquisitions', years: 3 });
    // con el parámetro apagado, ni las suma ni avisa
    const off = ok(run(flows({ PaymentsToAcquireBusinessesNetOfCashAcquired: () => 20 }), {}, withCourse({ reinvestmentIncludesAcquisitions: false })));
    expect(off.years[0]?.reinvestment).toBe(34);
    expect(off.flags.map((f) => f.kind)).not.toContain('no_acquisitions');
  });

  it('cada modo tiene su versión de parámetros', () => {
    const v = (c: ValuationConfig) => configVersion(VALUATION_CONFIG_PREFIX, c);
    expect(v(COURSE)).not.toBe(v(CFG));
    expect(v(withCourse({ reinvestmentIncludesAcquisitions: false }))).not.toBe(v(COURSE));
  });

  it('texto del aviso', () => {
    expect(intrinsicFlagText({ kind: 'no_acquisitions', years: 2 })).toContain('2 ejercicio(s)');
  });
});
