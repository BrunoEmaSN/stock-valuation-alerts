# Trading-alert-cripto — instrucciones para Claude Code

@MEMORY.md

## Qué es
Sistema de alertas long/short para cripto (futuros perpetuos). Un Worker de Cloudflare evalúa reglas sobre velas
de un exchange y avisa por Telegram. **Solo avisa: nunca opera.** Objetivo: costo cero (planes gratuitos).

Flujo que implementa: dirección (1d) → zona de interés (1h) → disparador (15m) → filtros → riesgo (stop / 1R / tamaño)
→ salidas. El estado actual, las decisiones y los pendientes están en `MEMORY.md` (importado arriba).

## Cómo trabajar conmigo
- Respondé en español rioplatense (voseo). Identificadores de código en inglés; comentarios, mensajes al usuario y logs en español.
- Pasos chicos y verificables. Antes de dar algo por hecho: `npm run typecheck && npm test`.
- Cada regla nueva lleva tests con sus casos borde (lateral, datos insuficientes, simetría long/short, sin look-ahead).
  Después de escribir los tests de una regla, hacé una mutación a propósito (romper la regla) y confirmá que algún test falla.
- No cambies parámetros de `src/core/config.ts` por intuición: son hipótesis que se calibran con backtest.
  Si proponés un cambio, explicá el porqué y dejá que lo decida el usuario.
- Si algo no se puede verificar desde acá (red a los exchanges, Cloudflare real, datos reales), decilo en vez de suponerlo.
- Antes de proponer algo que depende de un límite del plan gratuito (Cloudflare, Groq, Gemini), verificalo: cambian seguido.
- Al terminar una sesión, actualizá `MEMORY.md` (estado, decisiones, pendientes). Mantenelo corto (< ~250 líneas): condensá, no acumules.

## Comandos
```bash
npm install
npm test                    # vitest, no necesita internet
npm run typecheck           # tsc --noEmit
npm run dev                 # wrangler dev con cron simulable (--test-scheduled)
npm run deploy              # wrangler deploy
npm run record              # graba respuestas reales de los exchanges en test/fixtures/real/
npm run inspect             # qué "ve" el sistema ahora (datos reales de Bybit)
npm run inspect -- ETH-USDT-PERP --provider okx --set zone.swingAtrMult=2
npx wrangler deploy --dry-run --outdir /tmp/wr-out   # verifica que el bundle del Worker compila
npm audit --omit=dev        # vulnerabilidades que sí llegan al Worker (hoy: 0)
```
Hecho = typecheck + tests en verde (+ `wrangler deploy --dry-run` si se tocó el Worker).

## Arquitectura (puertos y adaptadores)
```
src/core/      núcleo PURO: indicators/ (ma, atr, pivots, zigzag, fib) · rules/ (direction, zone, trigger) · pipeline · config · candles · types
src/ports/     contratos: MarketDataPort, NotifierPort (+ ProviderError)
src/adapters/  market/{okx,bybit,binance,failover,http,symbols,index} · notify/telegram
src/app/       orquestación: probe, auth, inspect
src/index.ts   handlers del Worker (fetch + scheduled)
test/          unit + contrato + límites + escenarios sintéticos (series.ts, scenario.ts)
tools/         scripts de CLI (inspect, record-fixtures)
```

### Reglas de arquitectura (no negociables)
1. `src/core` es puro: sin `fetch`, `Date.now()`, `new Date()` sin argumento, `process.env`/`env`, `Math.random`.
   No importa de `adapters`, `app` ni `ports`. Lo verifica `test/boundaries.test.ts`: no lo debilites.
2. El tiempo entra por parámetro (`now`). En el cron se usa `event.scheduledTime`.
3. El exchange es intercambiable: todo detrás de `MarketDataPort`. Símbolo canónico `BASE-QUOTE-PERP|SPOT` (ej. `BTC-USDT-PERP`);
   el adaptador devuelve velas **cerradas**, ascendentes, numéricas, sin duplicados. Un proveedor nuevo debe pasar
   `test/adapters.contract.test.ts`.
4. Nunca recortar en silencio un `limit`: si excede el máximo del exchange, error `unsupported`.
5. No mezclar velas de proveedores distintos dentro del mismo cálculo (el respaldo es solo para cuando el principal se cae).
6. Sin look-ahead: pivotes y swings solo se confirman con velas posteriores. Hay tests de prefijo; mantenelos.
7. Short = espejo del long: una sola lógica evaluada sobre precios negados/reflejados, no dos implementaciones.
8. Los errores de proveedor se clasifican con `ProviderError` (`geo_blocked`, `rate_limited`, `http`, `network`, `parse`, `unsupported`).
9. Toda respuesta externa se valida con `zod`.
10. Cada señal guarda `rulesVersion(cfg)` para saber con qué parámetros se generó.

## Seguridad
- Sin claves de trading en ninguna parte. Solo datos públicos de mercado.
- Secretos con `wrangler secret put`; nunca en el repo ni en `wrangler.toml`. `.dev.vars` está en `.gitignore`.
- Endpoints públicos del Worker exigen `Authorization: Bearer <token>` (comparación en tiempo constante, `src/app/auth.ts`).
  El webhook de Telegram usará `secret_token` + verificación del user id permitido.
- No loguear tokens. Los errores de Telegram no incluyen la URL (contiene el token).
- Los datos que se envíen a una IA externa no incluyen equity, tamaño ni cuenta: solo múltiplos de R y datos de mercado.

## Convenciones
- TypeScript estricto con `noUncheckedIndexedAccess`; sin `any`.
- Dependencias de runtime: solo `zod`. No agregar otras sin una razón fuerte (el bundle del Worker tiene que seguir chico).
- Parámetros de reglas solo en `src/core/config.ts`; ningún número mágico dentro de las reglas.
- Un cambio de comportamiento de una regla = tests nuevos o ajustados en la misma tarea.
