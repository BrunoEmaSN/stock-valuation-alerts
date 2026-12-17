# alertas-cripto

Sistema de alertas long/short para cripto: Worker de Cloudflare + datos de un exchange + avisos por Telegram.
Solo avisa: no opera y no guarda claves de trading.

**Estado: fases 0 a 4** — esqueleto, adaptadores intercambiables, Worker de diagnóstico (`/probe`), núcleo de decisión (reglas 1 a 3), riesgo y salidas, y backtest.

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
npm test            # 149 tests, no necesitan internet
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

## Fase 2: núcleo de decisión (`src/core`)

```
indicators/  ma (sma, ema) · atr (Wilder) · pivots · zigzag (swings por umbral de ATR) · fib
rules/       direction (paso 1) · zone (paso 2) · trigger (paso 3)
pipeline.ts  dirección -> zona -> disparador, con corte temprano y motivo del corte
config.ts    todos los parámetros + rulesVersion (huella que se guarda con cada señal)
```

- **Paso 1, dirección (1d):** alcista si el cierre está sobre la EMA50 a más de `minDistanceAtr` y la EMA sube al menos `minSlopeAtr` por vela. Bajista es el espejo. Todo lo demás es "sin dirección" y el pipeline se corta.
- **Paso 2, zona (1h):** niveles de pivotes previos, retrocesos de Fibonacci (0.5/0.618/0.786) de la última pata a favor y EMA50/200, agrupados en clusters de ancho acotado. Zona válida = al menos 2 tipos de herramienta distintos. Cacheable por hora.
- **Paso 3, disparador (15m):** rechazo (mecha larga + cierre del lado correcto), cambio de estructura (cierre sobre el último pivote menor tras tocar la zona) o ruptura. **La primera ruptura de un nivel no se opera:** se devuelve en `breakObserved` para que el orquestador la cuente y se espere el retesteo.
- **Short = long espejado.** Una sola lógica evaluada sobre precios negados; los tests verifican la simetría.
- **Sin look-ahead:** pivotes y swings solo se confirman con velas posteriores, y hay tests que verifican que los resultados sobre un prefijo de la serie son un prefijo de los de la serie completa.
- **Puro:** nada de red, reloj ni entorno (lo verifica `test/boundaries.test.ts`).

### Inspección con datos reales (`npm run inspect`)

Muestra qué "ve" el sistema ahora mismo — dirección, zonas (con los niveles que las forman) y disparador —
para compararlo a ojo con el gráfico. Baja 300 velas 1d, 500 de 1h y 200 de 15m del proveedor elegido.

```bash
npm run inspect                                   # BTC-USDT-PERP con Bybit
npm run inspect -- ETH-USDT-PERP --provider okx
npm run inspect -- --set zone.swingAtrMult=2 --set trigger.wickRatio=0.5   # probar otros parámetros
```

El informe incluye las últimas velas (OHLC), la hora de cada pivote, la pata usada para Fibonacci con su retroceso actual
y si cada zona es soporte o resistencia respecto del precio: todo lo necesario para ubicarlo en el gráfico.
Las horas están en UTC (si tu gráfico está en UTC+1, sumá 1 h).

Qué mirar: ¿la dirección es la que vos le darías? ¿las zonas son las que dibujarías a mano?
¿el disparador cae en una vela razonable? Corrélo varias veces en días distintos.
Solo muestra el momento actual (no hay `--as-of` todavía: eso llega con el harness de backtest).

### Qué NO hace todavía (fases siguientes)
Filtros (horario, calendario macro, liquidez, enfriamiento), stop/1R/tamaño, salidas, persistencia del conteo de rupturas, caché de dirección y zonas, Telegram con botones, IA.

### Limitaciones conocidas
- Todos los parámetros de `config.ts` son hipótesis sin validar. Se calibran en la fase 3 (backtest).
- El ZigZag arranca sin dirección: el primer swing de la serie puede ser impreciso.
- Los tests usan series sintéticas. Que las reglas "funcionen" en ellas no dice nada sobre si dan ventaja en el mercado real.

## Siguiente (fase 3)
Harness de backtest con adaptador de reproducción (mismo núcleo, velas históricas), resultados en R, tramos en muestra / fuera de muestra y costos. Cuando la fase 1 esté validada del todo, sacar el trigger de prueba de `wrangler.toml`.

## Fase 4: backtest

```bash
npm run backtest                                   # BTC-USDT-PERP, último año, datos de Bybit
npm run backtest -- ETH-USDT-PERP --from 2025-06-01 --to 2026-06-01
npm run backtest -- --split 2026-06-01 --fee-bps 5.5 --slip-bps 2 --no-context-exit
```

Reproduce el MISMO pipeline que usará el Worker, vela 15m por vela 15m, viendo solo velas cerradas a cada instante
(sin look-ahead), con una posición a la vez. Mide en R, separa en muestra / fuera de muestra, descuenta comisión y
deslizamiento (no incluye funding) y escribe `out/backtest-<símbolo>.csv`. La historia se baja una vez a `data/`
(ambas carpetas están en `.gitignore`). Con menos de 30 operaciones el informe avisa que no es concluyente.

### Filtros de entrada (`src/core/filters.ts`)
- **Ventana operativa** (`filters.sessionStartUtcHour/EndUtcHour`, por defecto 12–02 UTC = 09–23 hs Argentina): rige con la hora de cierre de la vela que decide.
- **Zona intacta** (`filters.rejectBrokenZone`): no se entra si el precio ya está más allá del borde que invalida la zona.
- **R mínimo**, desactivado por defecto: `filters.minRAtr` (múltiplo de ATR) o `filters.minRCostMult` (costo ida y vuelta <= 1/mult de R).

### Experimentos con varios símbolos y años

```bash
npm run experiment -- download     # baja 6 símbolos x 5 años a data/ (~20 min por el rate limit de Bybit)
npm run experiment -- minr         # R mínimo: ATR vs costo, en muestra / fuera de muestra
npm run experiment -- weekly       # dirección diaria vs semanal
```
```bash
npm run trend                  # señales de tendencia diaria ahora (Donchian 55/20, stop 2 ATR), con niveles de mañana
npm run research -- baseline   # ¿la dirección diaria aporta algo? entradas al azar a favor / en contra
npm run research -- trend      # seguimiento de tendencia clásico (Donchian, cruce de EMAs), diario
npm run research -- robust     # intenta romper el resultado: por año, parámetros vecinos, costos, concentración, nulo, bootstrap
```
Usan la caché congelada de `data/` (resultados reproducibles); `--online` la actualiza.

