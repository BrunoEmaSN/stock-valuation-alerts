# stock-valuation-alerts

Tablero de valuación de acciones: para una lista elegida, dice cada día hábil si cada acción está **cara, normal o
barata frente a su propia historia** (10 años, mes a mes, con las cifras que se conocían en cada momento) y avisa por
Telegram solo cuando hay novedades. **Solo informa: no opera, no recomienda, no guarda claves.** La especificación
completa está en [`docs/spec.md`](docs/spec.md).

> El proyecto anterior (alertas de tendencia para cripto) quedó en el tag `v0.0.1` y en la rama
> `feature/validacion-simbolos-funding`. El repo se llamaba `trading-alert-cripto` (GitHub redirige la URL vieja).

## Cómo funciona

- **GitHub Actions** (`.github/workflows/diario.yml`), de lunes a viernes a las 08:17 y 08:47 de Argentina: baja balances
  de la SEC y precios (Yahoo → Tiingo), evalúa, manda los avisos y guarda el estado en la rama `estado` (la parte que
  podría delatar la cartera va cifrada). "Run workflow" = resumen completo a mano.
- **Valor intrínseco** (flujo de caja descontado en dos etapas, con el crecimiento sacado de los fundamentales) y margen
  de seguridad de cada acción, como contexto: no cambia la categoría.
- **Informe a pedido**: `/informe MSFT` en Telegram lanza el workflow `informe` (ticker cifrado), que arma las tablas de
  10 años (resultados, retorno sobre el capital, flujo libre, adónde fue el flujo libre, gestión del capital y el DCF)
  y el equipo directivo (compras y ventas de los directivos según el formulario 4, cambios en la dirección según los
  8-K y la trayectoria del CEO y del CFO escrita por IA con sus fuentes), y contesta con un enlace a la página que sirve
  el Worker. En local: `npm run informe -- MSFT`.
- **Worker de Cloudflare** (`src/index.ts`): atiende el botón "Ver detalle" y el comando `/informe`, sirve la página del
  informe y quita los botones a las 5 h.
- Costo cero: planes gratuitos de GitHub (repo público) y Cloudflare.

## Estructura

```
src/core/      núcleo puro (sin red, sin reloj, sin env): valuación, lista, avisos y textos
src/ports/     contratos: notificador, fuentes de datos, errores clasificados
src/adapters/  http · SEC · Yahoo · Tiingo · Tesoro · Telegram · estado (archivos, cifrado, esquemas)
src/app/       orquestación: corrida diaria, informes, fuentes con respaldo, botón, comando, vencimiento, auth
src/index.ts   Worker (botón, /informe, cron, /health)
tools/         report (local), daily (Actions), informe (local y Actions), state-key, set-webhook
config/        watchlist.json: la lista de seguimiento (pública)
docs/spec.md   especificación
```

`src/core` no importa `adapters`, `app` ni `ports` (lo verifica `test/boundaries.test.ts`).

## Puesta en marcha

Requisitos: Node 22+ y una cuenta de Cloudflare.

```bash
npm install
npm test && npm run typecheck
cp .dev.vars.example .dev.vars   # completar; nunca subir claves reales (el repo es público)
npm run report                   # evalúa la lista con datos reales y muestra el resumen (no manda nada)
```

Secretos de GitHub: `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `SEC_USER_AGENT` ("Nombre email"), `STATE_KEY`
(`npm run state-key`), `PORTFOLIO` (tickers separados por coma) y, opcionales, `TIINGO_KEY` y `GROQ_API_KEY`
(trayectoria del equipo directivo; plan gratuito de Groq). Variable de GitHub (no
secreta): `WORKER_URL` (para el enlace del informe).

Worker: `wrangler secret put` de `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, `STATE_KEY` y
`PROBE_TOKEN` (y, para `/informe`, `GITHUB_DISPATCH_TOKEN`: token de grano fino con permiso solo de Actions en este
repo); `npm run deploy`; después `WORKER_URL=https://… npm run set-webhook`.
