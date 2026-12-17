import { ProviderError } from '../../ports/market';

export interface ParsedSymbol {
  base: string;
  quote: string;
  kind: 'PERP' | 'SPOT';
}

/** BTC-USDT-PERP -> { base: 'BTC', quote: 'USDT', kind: 'PERP' } */
export function parseCanonicalSymbol(provider: string, symbol: string): ParsedSymbol {
  const m = /^([A-Z0-9]+)-([A-Z0-9]+)-(PERP|SPOT)$/.exec(symbol);
  if (!m) {
    throw new ProviderError(
      provider,
      'unsupported',
      `símbolo canónico inválido "${symbol}" (esperado BASE-QUOTE-PERP|SPOT)`,
    );
  }
  return { base: m[1] ?? '', quote: m[2] ?? '', kind: m[3] as 'PERP' | 'SPOT' };
}
