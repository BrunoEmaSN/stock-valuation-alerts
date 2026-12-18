/**
 * Comando local `report` (spec §5): evalúa la lista con datos reales y muestra el resumen completo en la terminal.
 * No manda nada ni guarda estado. Uso:
 *   npm run report                      # día evaluado = hábil anterior a hoy (hora de Argentina)
 *   npm run report -- --asof 2026-12-16 # otro día
 *   npm run report -- --html            # el HTML tal como iría a Telegram
 * Variables (.dev.vars): SEC_USER_AGENT (obligatoria), PORTFOLIO, TIINGO_KEY (opcionales).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SecFundamentals } from '../src/adapters/fundamentals/sec';
import { TiingoPrices } from '../src/adapters/prices/tiingo';
import { YahooPrices, YahooTenYear } from '../src/adapters/prices/yahoo';
import { TreasuryTenYear } from '../src/adapters/rates/treasury';
import { evaluateAll, type Sources } from '../src/app/evaluate-all';
import { parseWatchlist } from '../src/app/watchlist-config';
import { decide, runClock } from '../src/core/alerts/decide';
import { ALERTS_CONFIG, VALUATION_CONFIG } from '../src/core/config';
import { isIsoDate } from '../src/core/dates';
import { parsePortfolio, planWatchlist } from '../src/core/watchlist';

const args = process.argv.slice(2);
const asOfArg = args.includes('--asof') ? args[args.indexOf('--asof') + 1] : undefined;
if (asOfArg !== undefined && !isIsoDate(asOfArg)) throw new Error('--asof espera AAAA-MM-DD');

const toText = (html: string): string =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

async function main(): Promise<void> {
  const list = parseWatchlist(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', 'watchlist.json'), 'utf8')));
  const plan = planWatchlist(list, parsePortfolio(process.env.PORTFOLIO), ALERTS_CONFIG);
  const clock0 = runClock(Date.now(), ALERTS_CONFIG);
  const clock = asOfArg ? { ...clock0, asOf: asOfArg, late: false } : { ...clock0, late: false };

  const tiingoKey = process.env.TIINGO_KEY?.trim();
  const tiingo = tiingoKey ? [new TiingoPrices({ token: tiingoKey })] : [];
  const sources: Sources = {
    fundamentals: [new SecFundamentals({ userAgent: process.env.SEC_USER_AGENT ?? '' })],
    prices: [new YahooPrices(), ...tiingo],
    rates: [new TreasuryTenYear(), new YahooTenYear()],
  };

  const evaluated = plan.ok ? await evaluateAll(plan.entries, {}, clock.asOf, sources, VALUATION_CONFIG) : undefined;
  if (evaluated) {
    console.error(`Día evaluado: ${clock.asOf}. Bono a 10 años: ${evaluated.riskFree ? `${(evaluated.riskFree.value * 100).toFixed(2)} % (${evaluated.riskFree.source}, ${evaluated.riskFree.date})` : 'sin dato'}`);
    for (const d of evaluated.diagnostics) console.error(d.error ? `  ${d.ticker}: ${d.error}` : `  ${d.ticker}: balances ${d.facts}, precios ${d.prices}`);
  }
  const out = decide({ state: null, mode: 'manual', clock, plan, results: evaluated?.results ?? [] }, { alerts: ALERTS_CONFIG, cheapPercentile: VALUATION_CONFIG.cheapPercentile });
  for (const m of out.messages) {
    for (const c of m.chunks) {
      console.log(`\n───── ${m.kind}${m.silent ? ' (silencioso)' : ''} ─────`);
      console.log(args.includes('--html') ? c.text : toText(c.text));
      if (c.buttons) console.log(`[botones: ${c.buttons.flat().map((b) => b.text).join(' | ')}]`);
    }
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
