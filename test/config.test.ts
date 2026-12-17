import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, rulesVersion } from '../src/core/config';

describe('rulesVersion', () => {
  it('es estable para la misma configuración', () => {
    expect(rulesVersion(DEFAULT_CONFIG)).toBe(rulesVersion(structuredClone(DEFAULT_CONFIG)));
  });
  it('cambia si cambia cualquier parámetro', () => {
    const other = { ...DEFAULT_CONFIG, trigger: { ...DEFAULT_CONFIG.trigger, wickRatio: 0.65 } };
    expect(rulesVersion(other)).not.toBe(rulesVersion(DEFAULT_CONFIG));
  });
  it('tiene el formato esperado', () => {
    expect(rulesVersion(DEFAULT_CONFIG)).toMatch(/^r1-[0-9a-f]{8}$/);
  });
});
