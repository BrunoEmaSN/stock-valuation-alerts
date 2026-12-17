# alertas-cripto

Sistema de alertas long/short para cripto: Worker de Cloudflare + datos de un exchange + avisos por Telegram.
Solo avisa: no opera y no guarda claves de trading.

**Estado: fases 0 y 1** — esqueleto, adaptadores de datos intercambiables y Worker de diagnóstico (`/probe`).

## Arquitectura

```
src/core/      núcleo puro (sin red, sin reloj, sin env). Aquí van indicadores, reglas, riesgo, salidas.
src/ports/     contratos (MarketDataPort, NotifierPort)
src/adapters/  market/{okx,bybit,binance,failover}  ·  notify/telegram
src/app/       orquestación (probe, auth)
src/index.ts   handlers del Worker (fetch + scheduled)
```

Reglas: `core` no importa `adapters`, `app` ni `ports` (lo verifica `test/boundaries.test.ts`).
Cambiar de exchange = cambiar la variable `DATA_PROVIDERS` (orden = prioridad). El núcleo no se entera.

## Puesta en marcha

Requisitos: Node 20+ y una cuenta de Cloudflare (plan gratuito).

```bash
npm install
npm test            # 50+ tests, no necesitan internet
npm run typecheck
```

### 1) Bot de Telegram
1. En Telegram, hablá con **@BotFather** → `/newbot` → guardá el token.
2. Mandale cualquier mensaje a tu bot nuevo.
3. Obtené tu chat id: `curl https://api.telegram.org/bot<TOKEN>/getUpdates` → buscá `"chat":{"id":...}`.

### 2) Desarrollo local
```bash
cp .dev.vars.example .dev.vars   # completá los 3 valores
npm run dev                      # wrangler dev con cron simulable
# en otra terminal:
curl -H "Authorization: Bearer <PROBE_TOKEN>" http://localhost:8787/probe
curl "http://localhost:8787/__scheduled?cron=7+*+*+*+*"
```

### 3) Producción
```bash
npx wrangler login
npx wrangler secret put TELEGRAM_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put PROBE_TOKEN      # string largo y aleatorio: openssl rand -hex 32
npm run deploy
curl -H "Authorization: Bearer <PROBE_TOKEN>" https://alertas-cripto.<tu-subdominio>.workers.dev/probe
```

Te llega por Telegram qué exchanges responden **desde el Worker real**, con el datacenter (`colo`) de salida.
El cron (`7 * * * *`) repite el probe cada hora: sirve porque las ejecuciones por cron pueden salir
desde otro datacenter que las peticiones HTTP. Dejalo un día y mirá si el resultado cambia.

### 4) (Recomendado) Grabar respuestas reales
```bash
npm run record   # guarda test/fixtures/real/*.json
npm test         # ahora el contrato también corre contra datos reales
```

## Criterio de aceptación de la fase 1
- [ ] Al menos un proveedor da ✅ en 15m y 1d desde el Worker, en varias horas distintas.
- [ ] `npm run record` + `npm test` pasan con datos reales.
- [ ] Definido el orden de `DATA_PROVIDERS` según lo que anduvo.

## Siguiente (fase 2)
Indicadores (EMA, ATR, pivotes, Fibonacci) y reglas 1 a 3 en `src/core`, con pruebas unitarias.
Cuando la fase 1 esté validada, sacar el trigger de prueba de `wrangler.toml`.
