/**
 * Punto de entrada de la corrida diaria en GitHub Actions (spec §5). Los registros de Actions son PÚBLICOS: acá solo se
 * imprimen conteos; nunca tickers de la cartera, cifras, categorías, tokens ni el email de la SEC.
 * Variables: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, SEC_USER_AGENT, STATE_KEY, STATE_DIR (obligatorias); PORTFOLIO, TIINGO_KEY
 * (opcionales); GITHUB_EVENT_NAME y DAILY_PROGRAMADA (ver `runModeFromEnv`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SecFundamentals } from '../src/adapters/fundamentals/sec';
import { TelegramNotifier } from '../src/adapters/notify/telegram';
import { TiingoPrices } from '../src/adapters/prices/tiingo';
import { YahooPrices, YahooTenYear } from '../src/adapters/prices/yahoo';
import { TreasuryTenYear } from '../src/adapters/rates/treasury';
import { FileStateStore } from '../src/adapters/state/files';
import { runDaily, runModeFromEnv } from '../src/app/daily';
import { parseWatchlist } from '../src/app/watchlist-config';
import { ALERTS_CONFIG, VALUATION_CONFIG } from '../src/core/config';
import { parsePortfolio } from '../src/core/watchlist';

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`falta la variable ${name}`);
  return v.trim();
}

async function main(): Promise<void> {
  const list = parseWatchlist(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', 'watchlist.json'), 'utf8')));
  const tiingoKey = process.env.TIINGO_KEY?.trim();
  const tiingo = tiingoKey ? [new TiingoPrices({ token: tiingoKey })] : [];
  const outcome = await runDaily({
    now: Date.now(),
    mode: runModeFromEnv(process.env.GITHUB_EVENT_NAME, process.env.DAILY_PROGRAMADA),
    list,
    portfolio: parsePortfolio(process.env.PORTFOLIO),
    store: new FileStateStore(required('STATE_DIR'), required('STATE_KEY')),
    notifier: new TelegramNotifier(required('TELEGRAM_TOKEN'), required('TELEGRAM_CHAT_ID')),
    sources: {
      fundamentals: [new SecFundamentals({ userAgent: required('SEC_USER_AGENT') })],
      prices: [new YahooPrices(), ...tiingo],
      rates: [new TreasuryTenYear(), new YahooTenYear()],
    },
    valuation: VALUATION_CONFIG,
    alerts: ALERTS_CONFIG,
  });
  if (outcome.status === 'skipped') console.log('Día ya procesado: nada que hacer.');
  else if (outcome.configError) console.log('Configuración inválida: el detalle se mandó por Telegram.');
  else {
    const sources = Object.entries(outcome.priceSources).map(([s, n]) => `${s} ${n}`).join(', ') || 'ninguna';
    console.log(`OK, ${outcome.evaluated} de ${outcome.total} acciones evaluadas (cierre del ${outcome.asOf}); ${outcome.messages} mensaje(s). Precios: ${sources}.`);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'error desconocido');
  process.exit(1);
});
