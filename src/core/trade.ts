import type { RulesConfig } from './config';
import { rulesVersion } from './config';
import type { TradeSpec } from './exits/manage';
import { planTargets, type ExitTargets } from './exits/targets';
import type { EntryResult } from './pipeline';
import { checkMinR, checkZoneIntact } from './filters';
import { planRisk, type RiskPlan } from './risk/risk';

type EntryPass = Extract<EntryResult, { pass: true }>;

export interface TradePlan {
  entryResult: EntryPass;
  risk: RiskPlan;
  targets: ExitTargets;
  /** huella de la configuración con que se generó (regla 10) */
  rulesVersion: string;
  /** listo para `openPosition` / `simulateTrade` */
  spec: TradeSpec;
}

export type TradePlanResult = { pass: true; plan: TradePlan } | { pass: false; stage: 'risk' | 'exits' | 'filter'; reason: string };

/** Convierte una entrada válida en un plan completo: stop, 1R, tamaño y objetivos. No decide si operar: eso son los filtros. */
export function planTrade(input: {
  entry: EntryPass;
  entryPrice: number;
  riskAmount: number;
  qtyStep?: number;
  cfg: RulesConfig;
}): TradePlanResult {
  const { entry, entryPrice, riskAmount, qtyStep, cfg } = input;
  const intact = checkZoneIntact(entry.side, entryPrice, entry.zone, cfg);
  if (!intact.pass) return { pass: false, stage: 'filter', reason: intact.reason };
  const risk = planRisk({ side: entry.side, entry: entryPrice, zone: entry.zone, riskAmount, ...(qtyStep ? { qtyStep } : {}), cfg });
  if (!risk.pass) return { pass: false, stage: 'risk', reason: risk.reason };
  const minR = checkMinR(risk.plan.r, entryPrice, entry.zone.atr, cfg);
  if (!minR.pass) return { pass: false, stage: 'filter', reason: minR.reason };
  const t = planTargets({ side: entry.side, entry: entryPrice, r: risk.plan.r, leg: entry.leg, cfg });
  if (!t.pass) return { pass: false, stage: 'exits', reason: t.reason };
  const { stop, r } = risk.plan;
  return {
    pass: true,
    plan: {
      entryResult: entry,
      risk: risk.plan,
      targets: t.targets,
      rulesVersion: rulesVersion(cfg),
      spec: { side: entry.side, entry: entryPrice, stop, r, tp1: t.targets.tp1, tp2: t.targets.tp2, fractions: t.targets.fractions },
    },
  };
}
