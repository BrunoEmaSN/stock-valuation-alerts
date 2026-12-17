import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const coreDir = join(__dirname, '..', 'src', 'core');
const files = readdirSync(coreDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

describe('el núcleo (src/core) es puro', () => {
  it('hay archivos que revisar', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s no importa adaptadores, app ni puertos', (f) => {
    const src = readFileSync(join(coreDir, f), 'utf8');
    expect(src).not.toMatch(/from\s+['"](\.\.\/)+(adapters|app|ports)\b/);
    expect(src).not.toMatch(/from\s+['"]\.\.\/index/);
  });

  it.each(files)('%s no usa reloj, red ni entorno', (f) => {
    const src = readFileSync(join(coreDir, f), 'utf8');
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/Date\.now\s*\(/);
    expect(src).not.toMatch(/new Date\s*\(\s*\)/);
    expect(src).not.toMatch(/process\.env|\benv\./);
    expect(src).not.toMatch(/Math\.random\s*\(/);
  });
});
