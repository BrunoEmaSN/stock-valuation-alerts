import { rulesVersion, type RulesConfig } from '../core/config';
import { evaluateEntry } from '../core/pipeline';
import { planTrade } from '../core/trade';
import { evaluateDirection } from '../core/rules/direction';
import { findZones, zoneContaining, type Zone } from '../core/rules/zone';
import type { Candle, Side } from '../core/types';
import type { MarketDataPort } from '../ports/market';

/** Riesgo de ejemplo (USDT) solo para mostrar el tamaño en el informe; no es equity ni configuración real. */
const EXAMPLE_RISK = 100;

export interface InspectArgs {
  provider: string;
  symbol: string;
  now: number;
  cfg: RulesConfig;
  d1: readonly Candle[];
  h1: readonly Candle[];
  m15: readonly Candle[];
  breaks?: ReadonlyMap<string, number>;
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
const fmt = (p: number) => (Math.abs(p) >= 10 ? p.toFixed(2) : p.toPrecision(5));
const sgn = (x: number, d = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const lastT = (c: readonly Candle[]) => (c.length ? iso((c[c.length - 1] as Candle).t) : '—');

/** `prices` = [cierre previo, cierre actual]: mismo criterio que usa el pipeline (zoneContaining). */
function zoneLines(zones: readonly Zone[], prices: readonly number[], cfg: RulesConfig, maxZones = 6): string[] {
  const price = prices[prices.length - 1] ?? Number.NaN;
  if (zones.length === 0) return ['    (ninguna zona de confluencia)'];
  const byDist = [...zones].sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price)).slice(0, maxZones);
  const lines: string[] = [];
  byDist.forEach((z, k) => {
    const prox = cfg.zone.proximityAtr * z.atr;
    const inside = price >= z.low && price <= z.high;
    const near = !inside && prices.some((p) => p >= z.low - prox && p <= z.high + prox);
    const where = inside
      ? '← PRECIO DENTRO'
      : near
        ? `← precio cerca (${sgn((price - z.mid) / z.atr)} ATR del centro)`
        : `${sgn((price - z.mid) / z.atr)} ATR del centro`;
    const role = inside ? 'dentro' : z.mid > price ? 'resistencia ↑' : 'soporte ↓';
    lines.push(`    #${k + 1}  ${fmt(z.low)} – ${fmt(z.high)}  [${z.tools.join('+')}]  ${role} · ${where}`);
    const uniq = [...new Set(z.levels.map((l) => `${l.label} @ ${fmt(l.price)}${l.t ? ` · ${iso(l.t)}` : ''}`))];
    for (const u of uniq.slice(0, 6)) lines.push(`          · ${u}`);
    if (uniq.length > 6) lines.push(`          · … y ${uniq.length - 6} más`);
  });
  return lines;
}

/** Informe legible del estado del sistema para un momento dado. Puro: no hace red. */
export function formatInspect(a: InspectArgs): string {
  const { cfg } = a;
  const breaks = a.breaks ?? new Map<string, number>();
  const price = a.m15.length ? (a.m15[a.m15.length - 1] as Candle).c : Number.NaN;
  const out: string[] = [];

  out.push(`=== INSPECCIÓN ${a.symbol} · ${a.provider} · ${iso(a.now)} ===`);
  out.push(`Reglas ${rulesVersion(cfg)}`);
  out.push(
    `Velas cerradas: 1d ${a.d1.length} (última ${lastT(a.d1)}) · 1h ${a.h1.length} (última ${lastT(a.h1)}) · 15m ${a.m15.length} (última ${lastT(a.m15)})`,
  );
  out.push(`Precio (cierre 15m): ${fmt(price)}  ·  horas en UTC (si tu gráfico está en UTC+1, sumá 1 h)`);
  out.push('');
  out.push('ÚLTIMAS VELAS (hora de apertura)');
  const candleLine = (c: Candle) => `    ${iso(c.t)}  O ${fmt(c.o)}  H ${fmt(c.h)}  L ${fmt(c.l)}  C ${fmt(c.c)}`;
  out.push('  15m:');
  for (const c of a.m15.slice(-6)) out.push(candleLine(c));
  out.push('  1h:');
  for (const c of a.h1.slice(-3)) out.push(candleLine(c));
  out.push('');

  // [1] Dirección
  const dir = evaluateDirection(a.d1, cfg);
  out.push('[1] DIRECCIÓN (1d)');
  if (dir.pass) {
    const d = dir.data;
    out.push(`    ✅ ${d.trend === 'up' ? 'alcista → solo long' : 'bajista → solo short'}`);
    out.push(
      `    cierre ${fmt(d.close)} · EMA${cfg.direction.emaPeriod} ${fmt(d.ema)} · ATR ${fmt(d.atr)} · distancia ${sgn(d.distAtr)} ATR · pendiente ${sgn(d.slopeAtr, 3)} ATR/vela`,
    );
  } else {
    out.push(`    ❌ ${dir.reason}`);
  }
  out.push('');

  // [2] Zonas
  const sides: Side[] = dir.pass ? [dir.data.side] : ['long', 'short'];
  out.push(`[2] ZONAS (1h)${dir.pass ? '' : ' — referencia, sin dirección no se opera'}`);
  for (const side of sides) {
    const z = findZones(a.h1, side, cfg);
    out.push(`  ${side === 'long' ? 'Para long (soportes y retrocesos de la pata alcista)' : 'Para short (resistencias y retrocesos de la pata bajista)'}:`);
    if (!z.pass) {
      out.push(`    ❌ ${z.reason}`);
      continue;
    }
    out.push(`    ATR 1h: ${fmt(z.atr)} · tolerancia de proximidad: ${fmt(cfg.zone.proximityAtr * z.atr)}`);
    if (z.leg) {
      const span = z.leg.fromPrice - z.leg.toPrice;
      const retr = span !== 0 ? ((price - z.leg.toPrice) / span) * 100 : Number.NaN;
      out.push(
        `    Pata para Fibonacci: ${fmt(z.leg.fromPrice)} (${iso(z.leg.fromT)}) → ${fmt(z.leg.toPrice)} (${iso(z.leg.toT)}) · retroceso actual ${retr.toFixed(0)}%`,
      );
    } else {
      out.push('    Pata para Fibonacci: ninguna confirmada (sin niveles fib)');
    }
    out.push(...zoneLines(z.zones, a.m15.slice(-2).map((c) => c.c), cfg));
    const prev = a.m15[a.m15.length - 2];
    const hit = prev ? zoneContaining(z.zones, [prev.c, price], cfg) : undefined;
    out.push(hit ? `    → el precio está en la zona ${fmt(hit.low)} – ${fmt(hit.high)}` : '    → el precio no está en ninguna zona');
  }
  out.push('');

  // [3] Resultado del pipeline completo
  const r = evaluateEntry({ candles1d: a.d1, candles1h: a.h1, candles15m: a.m15, breaks, cfg });
  out.push('[3] DISPARADOR Y RESULTADO');
  if (r.pass) {
    out.push(`    ✅ SEÑAL ${r.side.toUpperCase()} · disparador: ${r.trigger.kind}${r.trigger.level ? ` (nivel ${fmt(r.trigger.level)})` : ''}`);
    out.push(`    zona ${fmt(r.zone.low)} – ${fmt(r.zone.high)} [${r.zone.tools.join('+')}] · vela ${iso(r.trigger.candleT)}`);
    out.push('');
    out.push(`[4] PLAN (entrada = cierre 15m; riesgo de ejemplo ${EXAMPLE_RISK} USDT)`);
    const plan = planTrade({ entry: r, entryPrice: price, riskAmount: EXAMPLE_RISK, cfg });
    if (!plan.pass) {
      out.push(`    ❌ sin plan — «${plan.stage}»: ${plan.reason}`);
    } else {
      const { risk, targets: tg } = plan.plan;
      const f = tg.fractions;
      out.push(`    entrada ${fmt(risk.entry)} · stop ${fmt(risk.stop)} · 1R = ${fmt(risk.r)} (${risk.rAtr.toFixed(2)} ATR 1h)`);
      out.push(`    tamaño ${risk.size.toFixed(4)} (nocional ${fmt(risk.notional)})`);
      out.push(`    ${(f.tp1 * 100).toFixed(0)}% en ${fmt(tg.tp1)} (+${tg.tp1R.toFixed(2)}R, stop a breakeven) · ${(f.tp2 * 100).toFixed(0)}% en ${fmt(tg.tp2)} (+${tg.tp2R.toFixed(2)}R) · ${(f.runner * 100).toFixed(0)}% trailing EMA${cfg.exits.trailEmaPeriod} 15m`);
    }
  } else {
    out.push(`    ❌ no hay señal — se corta en «${r.stage}»: ${r.reason}`);
    for (const d of r.detail ?? []) out.push(`       ${d}`);
  }
  if (r.breakObserved) out.push(`    ruptura observada en ${r.breakObserved.levelKey} (el orquestador la contaría)`);
  return out.join('\n');
}

/** Baja las velas con el proveedor indicado y arma el informe. Es la única parte con red. */
export async function inspectNow(i: {
  provider: MarketDataPort;
  symbol: string;
  now: number;
  cfg: RulesConfig;
}): Promise<string> {
  const { provider, symbol, now, cfg } = i;
  const [d1, h1, m15] = await Promise.all([
    provider.getCandles(symbol, '1d', 300, now),
    provider.getCandles(symbol, '1h', 500, now),
    provider.getCandles(symbol, '15m', 200, now),
  ]);
  return formatInspect({ provider: provider.name, symbol, now, cfg, d1, h1, m15 });
}

/**
 * Aplica overrides tipo "zone.swingAtrMult=2" a una copia de la config.
 * Solo permite tocar claves que ya existen y respeta el tipo (número, booleano, lista de números).
 */
export function applyOverrides(cfg: RulesConfig, sets: readonly string[]): RulesConfig {
  const out = structuredClone(cfg) as unknown as Record<string, unknown>;
  for (const s of sets) {
    const m = /^([\w.]+)=(.+)$/.exec(s);
    if (!m) throw new Error(`Override inválido "${s}" (usar ruta.clave=valor)`);
    const path = (m[1] as string).split('.');
    const raw = m[2] as string;
    let node: unknown = out;
    for (const k of path.slice(0, -1)) {
      node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[k] : undefined;
      if (typeof node !== 'object' || node === null) throw new Error(`Ruta inexistente: ${m[1]}`);
    }
    const holder = node as Record<string, unknown>;
    const key = path[path.length - 1] as string;
    if (!(key in holder)) throw new Error(`Ruta inexistente: ${m[1]}`);
    const cur = holder[key];
    if (typeof cur === 'number') {
      const v = Number(raw);
      if (!Number.isFinite(v)) throw new Error(`"${raw}" no es un número (${m[1]})`);
      holder[key] = v;
    } else if (typeof cur === 'boolean') {
      if (raw !== 'true' && raw !== 'false') throw new Error(`"${raw}" no es true/false (${m[1]})`);
      holder[key] = raw === 'true';
    } else if (Array.isArray(cur) && cur.every((x) => typeof x === 'number')) {
      const v = raw.split(',').map(Number);
      if (v.some((x) => !Number.isFinite(x))) throw new Error(`"${raw}" no es una lista de números (${m[1]})`);
      holder[key] = v;
    } else {
      throw new Error(`No se puede modificar ${m[1]} desde la línea de comandos`);
    }
  }
  return out as unknown as RulesConfig;
}
