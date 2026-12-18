/**
 * Esquemas (zod) de lo que se guarda en la rama `estado`. Sin dependencias de Node: los usa también el Worker, que lee
 * `fichas.json` y `private.enc` desde GitHub (datos externos: se validan siempre).
 */
import type { LeadershipProfile } from '../../core/insiders';
import { z } from 'zod';
import type { PrivateState, PublicState } from '../../core/alerts/decide';
import type { Evaluation } from '../../core/valuation/evaluate';
import type { Informe } from '../../core/report';
import type { WatchEntry } from '../../core/valuation/point';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const verdict = z.enum(['barata', 'normal', 'cara', 'sin_datos']);
const primary = z.enum(['pe', 'ev_ebitda']);
const exclusion = z.enum(['no_price', 'no_facts', 'non_positive', 'missing_balance']);
const num = z.number().finite();

export const publicStateSchema = z
  .object({
    v: z.literal(1),
    lastProcessedDay: date.optional(),
    lastMonthlyCheck: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    verdicts: z.record(z.string(), verdict),
    failures: z.object({ count: z.number().int().min(0), lastDay: date.optional(), alerted: z.boolean() }).strict(),
  })
  .strict() satisfies z.ZodType<PublicState>;

export const privateStateSchema = z
  .object({
    lastOtherMessageDay: date.optional(),
    lastMessageDay: date.optional(),
    buttonMessages: z.array(z.object({ messageId: z.number().int(), sentAt: z.number() }).strict()).optional(),
  })
  .strict() satisfies z.ZodType<PrivateState>;

const reasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('no_price') }),
  z.object({ kind: z.literal('current_not_computable'), cause: exclusion }),
  z.object({ kind: z.literal('short_history'), valid: z.number().int(), min: z.number().int() }),
  z.object({ kind: z.literal('too_many_excluded'), excluded: z.number().int(), window: z.number().int(), maxFraction: num }),
]);

const flagSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('annual_only'), periodEnd: date }),
  z.object({ kind: z.literal('negative_income') }),
  z.object({ kind: z.literal('tax_rate'), rate: num }),
  z.object({ kind: z.literal('ocf_jump'), change: num }),
  z.object({ kind: z.literal('shares_jump'), change: num }),
  z.object({ kind: z.literal('stale'), days: z.number().int(), limit: z.number().int() }),
  z.object({ kind: z.literal('missing_balance') }),
]);

const intrinsicFlagSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('no_sbc') }),
  z.object({ kind: z.literal('no_da') }),
  z.object({ kind: z.literal('no_working_capital'), years: z.number().int() }),
  z.object({ kind: z.literal('tax_fallback'), years: z.number().int() }),
  z.object({ kind: z.literal('no_acquisitions'), years: z.number().int() }),
  z.object({ kind: z.literal('growth_clamped'), raw: num, to: num }),
]);

const intrinsicSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.object({
      fcf0: num,
      maintenanceCapex: num,
      expansionCapex: num,
      years: z.array(
        z.object({ end: date, nopat: num, reinvestment: num, investedCapital: num, reinvestmentRate: num, roic: num, growth: num }),
      ),
      growthRaw: num,
      growth: num,
      medianReinvestmentRate: num,
      medianRoic: num,
      discountRate: num,
      terminalGrowth: num,
      equityValue: num,
      perUnit: num,
      margin: num,
      sensitivity: z.object({ growth: num, perUnit: num, margin: num }),
      flags: z.array(intrinsicFlagSchema),
    }),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('missing_cash_flow') }),
      z.object({ kind: z.literal('non_positive_fcf'), fcf: num }),
      z.object({ kind: z.literal('few_growth_years'), valid: z.number().int(), min: z.number().int() }),
      z.object({ kind: z.literal('no_rate') }),
      z.object({ kind: z.literal('rate_below_terminal'), rate: num, terminal: num }),
    ]),
    flags: z.array(intrinsicFlagSchema),
  }),
]);

export const evaluationSchema = z.object({
  ticker: z.string(),
  asOf: date,
  configVersion: z.string(),
  primary,
  verdict,
  reason: reasonSchema.optional(),
  percentile: num.nullable(),
  current: num.nullable(),
  history: z.object({
    window: z.number().int(),
    valid: z.number().int(),
    excluded: z.object({ no_price: z.number().int(), no_facts: z.number().int(), non_positive: z.number().int(), missing_balance: z.number().int() }),
    median: num.nullable(),
  }),
  today: z
    .object({
      priceDate: date,
      price: num,
      marketCap: num,
      ev: num.nullable(),
      pe: num.nullable(),
      evEbitda: num.nullable(),
      fcfYield: num.nullable(),
      pb: num.nullable(),
      basis: z.enum(['ttm', 'annual']),
      periodEnd: date,
    })
    .optional(),
  impliedGrowth: num.nullable(),
  intrinsic: intrinsicSchema.optional(),
  flags: z.array(flagSchema),
}) satisfies z.ZodType<Evaluation>;

/** Ficha publicada: la evaluación más lo necesario para mostrarla (nombre y múltiplo), nunca si está en la cartera. */
export interface Ficha {
  entry: Pick<WatchEntry, 'ticker' | 'name' | 'primary'>;
  evaluation: Evaluation;
  /** de qué fuente salió cada dato (spec §4.1); ausente en fichas anteriores a v1.0.1 */
  sources?: { facts: string; prices: string };
}

export interface Fichas {
  v: 1;
  /** día evaluado de la última corrida */
  asOf: string;
  /** de dónde salió el bono a 10 años de la última corrida (ausente si ninguna fuente respondió) */
  rate?: { source: string; date: string };
  stocks: Record<string, Ficha>;
}

const sourceName = z.string().min(1).max(40);

export const fichasSchema = z.object({
  v: z.literal(1),
  asOf: date,
  rate: z.object({ source: sourceName, date }).optional(),
  stocks: z.record(
    z.string(),
    z.object({
      entry: z.object({ ticker: z.string(), name: z.string(), primary }),
      evaluation: evaluationSchema,
      sources: z.object({ facts: sourceName, prices: sourceName }).optional(),
    }),
  ),
}) satisfies z.ZodType<Fichas>;

// --- informe a pedido (spec §6.7): lo lee el Worker para armar la página ---
const nn = num.nullable();
const allocationSchema = z.object({ expansionCapex: nn, acquisitions: nn, buybacks: nn, netDebtRepayment: nn, dividends: nn, total: nn });
const managementSchema = z.object({ netDebt: nn, netDebtToEbitda: nn, interestCoverage: nn, sbcToNetIncome: nn });
const yearRowSchema = z.object({
  end: date,
  income: z.object({
    revenue: nn,
    revenueGrowth: nn,
    ebitda: nn,
    ebitdaMargin: nn,
    da: nn,
    ebit: nn,
    ebitMargin: nn,
    interestExpense: nn,
    pretax: nn,
    tax: nn,
    taxRate: nn,
    netIncome: nn,
    netMargin: nn,
    dilutedShares: nn,
    sharesGrowth: nn,
    eps: nn,
    epsGrowth: nn,
  }),
  returns: z.object({
    nopat: nn,
    taxFallback: z.boolean(),
    cash: nn,
    debt: nn,
    leases: nn,
    equity: nn,
    deduction: nn,
    investedCapital: nn,
    roe: nn,
    roic: nn,
    reinvestmentRate: nn,
    growth: nn,
  }),
  cashFlow: z.object({
    ocf: nn,
    capex: nn,
    maintenanceCapex: nn,
    expansionCapex: nn,
    sbc: nn,
    workingCapitalChange: nn,
    fcf: nn,
    fcfMargin: nn,
    fcfPerShare: nn,
    fcfGrowth: nn,
  }),
  allocation: allocationSchema,
  management: managementSchema,
});

const part = <T extends z.ZodTypeAny>(value: T) =>
  z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), value }), z.object({ ok: z.literal(false), reason: z.string().max(500) })]);
const amountSchema = z.object({ count: z.number().int().min(0), shares: num, usd: num });
const httpsUrl = z.string().max(1000).regex(/^https?:\/\/[^\s"'<>]+$/);
export const profileSchema = z.object({
  generated: date,
  model: z.string().max(100),
  text: z.string().max(4000),
  sources: z.array(z.object({ title: z.string().max(200), url: httpsUrl })).max(20),
}) satisfies z.ZodType<LeadershipProfile>;
const peopleSchema = z.object({
  insiders: part(
    z.object({
      from: date,
      to: date,
      filings: z.number().int().min(0),
      bought: amountSchema,
      sold: amountSchema,
      plannedSold: amountSchema,
      withoutPrice: z.number().int().min(0),
      owners: z
        .array(z.object({ name: z.string().max(200), title: z.string().max(200), bought: amountSchema, sold: amountSchema, plannedSold: amountSchema, owned: nn, lastFiled: date }))
        .max(1000),
      ownedTotal: num,
      sharesOutstanding: nn,
      ownedFraction: nn,
    }),
  ),
  leadership: part(z.array(z.object({ filed: date, items: z.array(z.string().max(10)).max(30), url: httpsUrl })).max(500)),
  profile: part(profileSchema),
});

export const informeSchema = z.object({
  v: z.literal(4),
  ticker: z.string().regex(/^[A-Z][A-Z0-9-]{0,9}$/),
  name: z.string().max(200),
  cik: z.string().regex(/^\d{1,10}$/),
  asOf: date,
  inList: z.boolean(),
  primary,
  riskPremium: num,
  evaluation: evaluationSchema.optional(),
  tables: z.object({
    deducts: z.enum(['cash', 'marketable_securities']),
    reinvestmentIncludesAcquisitions: z.boolean(),
    years: z.array(yearRowSchema).max(50),
    medians: z.object({ roe: nn, roic: nn, reinvestmentRate: nn, growth: nn, allocation: allocationSchema, management: managementSchema }),
  }),
  dcf: z
    .object({
      rows: z.array(z.object({ year: z.number().int(), fcf: num, discountFactor: num, presentValue: num })).max(50),
      terminalValue: num,
      terminalPresentValue: num,
      equityValue: num,
    })
    .optional(),
  sources: z.object({ facts: sourceName, prices: sourceName.optional(), rate: sourceName.optional() }),
  people: peopleSchema.optional(),
}) satisfies z.ZodType<Informe>;
