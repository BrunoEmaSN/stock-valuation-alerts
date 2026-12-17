import { describe, expect, it } from 'vitest';
import { applyOverrides, formatInspect } from '../src/app/inspect';
import { DEFAULT_CONFIG } from '../src/core/config';
import { DAY, candlesFromCloses, path } from './series';
import { daily, hourly, m15, m15Base } from './scenario';

const base = { provider: 'fake', symbol: 'BTC-USDT-PERP', now: 1_700_000_000_000, cfg: DEFAULT_CONFIG, d1: daily, h1: hourly, m15 };

describe('formatInspect', () => {
  it('muestra dirección, zonas y señal en el camino feliz', () => {
    const t = formatInspect(base);
    expect(t).toContain('[1] DIRECCIÓN (1d)');
    expect(t).toContain('✅ alcista → solo long');
    expect(t).toMatch(/\[(pivot\+fib|fib\+pivot)\]/);
    expect(t).toContain('precio cerca');
    expect(t).toContain('✅ SEÑAL LONG · disparador: rejection');
    expect(t).toMatch(/Reglas r1-[0-9a-f]{8}/);
    expect(t).toContain('ÚLTIMAS VELAS');
    expect(t).toContain('Pata para Fibonacci:');
    expect(t).toMatch(/retroceso actual \d+%/);
    expect(t).toMatch(/soporte ↓|resistencia ↑/);
    expect(t).toMatch(/pivote (alto|bajo) @ [\d.]+ · \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z/);
  });

  it('sin dirección: dice por qué y muestra zonas de referencia para ambos lados', () => {
    const flat = candlesFromCloses(path([[0, 100], [299, 100]], 2, 0.3), { stepMs: DAY, rangePct: 0.01 });
    const t = formatInspect({ ...base, d1: flat });
    expect(t).toContain('❌');
    expect(t).toContain('referencia, sin dirección no se opera');
    expect(t).toContain('Para long');
    expect(t).toContain('Para short');
    expect(t).toContain('se corta en «direction»');
  });

  it('sin disparador: informa la etapa y el motivo del corte', () => {
    const t = formatInspect({ ...base, m15: m15Base });
    expect(t).toContain('no hay señal — se corta en «trigger»');
  });

  it('con señal: muestra el plan (stop, 1R, tamaño y objetivos)', () => {
    const t = formatInspect(base);
    expect(t).toContain('[4] PLAN');
    expect(t).toMatch(/stop .* · 1R = /);
    expect(t).toMatch(/50% en .*stop a breakeven/);
    expect(t).toContain('trailing EMA20 15m');
  });

  it('sin señal: no hay bloque de plan', () => {
    expect(formatInspect({ ...base, m15: m15Base })).not.toContain('[4] PLAN');
  });

  it('con datos insuficientes lo dice en vez de romper', () => {
    const t = formatInspect({ ...base, h1: hourly.slice(0, 50), d1: daily.slice(0, 30) });
    expect(t).toContain('datos insuficientes');
  });

  it('no usa red ni reloj: misma entrada, mismo informe', () => {
    expect(formatInspect(base)).toBe(formatInspect(base));
  });
});

describe('applyOverrides', () => {
  it('cambia números, booleanos y listas sin tocar la original', () => {
    const r = applyOverrides(DEFAULT_CONFIG, [
      'zone.swingAtrMult=2',
      'trigger.breakout.skipFirstBreak=false',
      'zone.fibRatios=0.382,0.618',
    ]);
    expect(r.zone.swingAtrMult).toBe(2);
    expect(r.trigger.breakout.skipFirstBreak).toBe(false);
    expect(r.zone.fibRatios).toEqual([0.382, 0.618]);
    expect(DEFAULT_CONFIG.zone.swingAtrMult).toBe(3);
    expect(DEFAULT_CONFIG.trigger.breakout.skipFirstBreak).toBe(true);
  });

  it('rechaza rutas inexistentes, tipos incorrectos y formatos inválidos', () => {
    expect(() => applyOverrides(DEFAULT_CONFIG, ['zone.noExiste=1'])).toThrow(/inexistente/);
    expect(() => applyOverrides(DEFAULT_CONFIG, ['nada.nada=1'])).toThrow(/inexistente/);
    expect(() => applyOverrides(DEFAULT_CONFIG, ['zone.swingAtrMult=abc'])).toThrow(/no es un número/);
    expect(() => applyOverrides(DEFAULT_CONFIG, ['trigger.breakout.enabled=si'])).toThrow(/true\/false/);
    expect(() => applyOverrides(DEFAULT_CONFIG, ['zone=1'])).toThrow(/No se puede modificar/);
    expect(() => applyOverrides(DEFAULT_CONFIG, ['sin igual'])).toThrow(/inválido/);
  });

  it('el rulesVersion cambia al aplicar un override', async () => {
    const { rulesVersion } = await import('../src/core/config');
    expect(rulesVersion(applyOverrides(DEFAULT_CONFIG, ['zone.swingAtrMult=2']))).not.toBe(rulesVersion(DEFAULT_CONFIG));
  });
});
