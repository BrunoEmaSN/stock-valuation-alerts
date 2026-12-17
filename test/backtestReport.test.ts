import { describe, expect, it } from 'vitest';
import { formatBacktest, summaryLine, type BacktestReportInput } from '../src/app/backtest';
import { DEFAULT_BACKTEST, runBacktest } from '../src/core/backtest/engine';
import { summarize } from '../src/core/backtest/stats';
import { DEFAULT_CONFIG, rulesVersion } from '../src/core/config';
import { base15, d1, h1, rallyThenFade } from './btscenario';

const m15 = [...base15, ...rallyThenFade()];
const cfg = { ...DEFAULT_CONFIG, filters: { ...DEFAULT_CONFIG.filters, sessionEnabled: false } };
const result = runBacktest({ dir: d1, h1, m15, fromT: m15[0]!.t, toT: 9e15, cfg, bt: DEFAULT_BACKTEST });
const input: BacktestReportInput = {
  symbol: 'BTC-USDT-PERP', provider: 'bybit', fromT: m15[0]!.t, toT: m15.at(-1)!.t + 900_000,
  splitT: m15[0]!.t + 1000, rulesVersion: rulesVersion(DEFAULT_CONFIG), bt: DEFAULT_BACKTEST,
  counts: { dir: d1.length, h1: h1.length, m15: m15.length },
  gaps: { dir: [], h1: [], m15: [] }, result,
};

describe('informe del backtest', () => {
  const text = formatBacktest(input);

  it('trae encabezado, supuestos de costos y huecos', () => {
    expect(text).toContain('BACKTEST BTC-USDT-PERP · bybit');
    expect(text).toContain(`Reglas ${rulesVersion(DEFAULT_CONFIG)}`);
    expect(text).toContain('SIN funding');
    expect(text).toContain('Huecos en los datos: ninguno');
  });

  it('muestra el embudo y los cortes de muestra', () => {
    expect(text).toContain('EMBUDO');
    expect(text).toContain(`evaluaciones          ${result.funnel.evaluations}`);
    expect(text).toContain('en muestra');
    expect(text).toContain('fuera de m.');
  });

  it('con pocas operaciones avisa que no es concluyente (y dice que no valida ni descarta)', () => {
    expect(text).toContain('⚠ n<30: no concluyente');
    expect(text).toContain('NO valida ni descarta');
  });

  it('avisa de huecos en los datos', () => {
    const t = formatBacktest({ ...input, gaps: { ...input.gaps, h1: [{ after: 1, missing: 3 }] } });
    expect(t).toContain('⚠ Huecos en los datos: h1 (1)');
  });

  it('sin operaciones: lo dice y manda a mirar el embudo', () => {
    const t = formatBacktest({ ...input, result: { trades: [], funnel: result.funnel } });
    expect(t).toContain('No hubo operaciones');
    expect(t).toContain('sin operaciones');
  });

  it('es determinístico', () => {
    expect(formatBacktest(input)).toBe(text);
  });

  it('summaryLine sin operaciones', () => {
    expect(summaryLine(summarize([]))).toBe('sin operaciones');
  });
});
