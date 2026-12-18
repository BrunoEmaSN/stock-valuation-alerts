# Instrucciones para Claude Code

@MEMORY.md

## Qué es
Tablero de valuación de acciones ("¿está cara o barata frente a su historia?") con avisos por Telegram, a costo cero:
la evaluación corre en GitHub Actions y un Worker de Cloudflare atiende el botón "Ver detalle". Todo se define en
**`docs/spec.md`**. La spec manda: si algo no está ahí,
se propone y se decide antes de programarlo. Estado y pendientes en `MEMORY.md`.

## Cómo trabajar conmigo
- Respondé en español rioplatense (voseo). Identificadores de código en inglés; comentarios, mensajes y logs en español.
- Pasos chicos y verificables. Antes de dar algo por hecho: `npm run typecheck && npm test`.
- Cada regla nueva lleva tests con sus casos borde (datos insuficientes, valores negativos, sin mirar el futuro).
  Después de escribirlos, rompé la regla a propósito y confirmá que algún test falla.
- No cambies parámetros de `src/core/config.ts` por intuición: son hipótesis. Si proponés un cambio, explicá el porqué y decide el usuario.
- Si algo no se puede verificar desde acá (red de Cloudflare o de GitHub, datos reales, límites), decilo en vez de suponerlo.
- Antes de proponer algo que depende de un límite de un plan gratuito (Cloudflare, GitHub, APIs), verificalo: cambian seguido.
- Al terminar una sesión, actualizá `MEMORY.md` (estado, decisiones, pendientes). Corto (< ~150 líneas): condensá.
- Las decisiones de producto van a `docs/spec.md` (con fecha en su historial), no solo a la conversación.

## Comandos
```bash
npm install
npm test             # vitest, sin internet
npm run typecheck    # tsc --noEmit
npm run dev          # wrangler dev
npm run deploy       # wrangler deploy
npm run report       # evalúa la lista con datos reales (lee .dev.vars) y muestra el resumen; no manda nada
npm run informe -- MSFT  # informe con tablas de 10 años de una acción (lee .dev.vars); guarda .informes/MSFT.json
npx wrangler deploy --dry-run --outdir /tmp/wr-out   # verifica que el bundle compila
npm audit --omit=dev # vulnerabilidades que llegan al Worker
```
Hecho = typecheck + tests en verde (+ `wrangler deploy --dry-run` si se tocó el Worker).

## Arquitectura (puertos y adaptadores)
```
src/core/      núcleo PURO: config (parámetros), dates, valuation/ (facts, point, evaluate, intrinsic, tables, stats),
               watchlist, alerts/ (decide, format), report (informe a pedido), report-page (HTML del informe),
               insiders (equipo directivo: formulario 4, 8-K, trayectoria)
src/ports/     contratos: NotifierPort, FundamentalsPort/PricesPort/RatePort/FilingsPort, ProfilePort (IA),
               WorkflowPort, ProviderError
src/adapters/  http (getJson/getText) · fundamentals/{sec,sec-filings} · prices/{yahoo,tiingo} · rates/treasury ·
               notify/telegram · ai/groq · github (workflow_dispatch) · state/{crypto,files,schemas} · d1 (sin uso)
src/app/       orquestación: daily (corrida diaria), evaluate-all, fallback (fuentes en orden), informe, people (equipo
               directivo), pedido (cifrado), command (/informe), informe-page (GET /informe), informe-aviso, button,
               expire, auth
src/index.ts   Worker: POST /telegram (botón y /informe), GET /informe, scheduled (vencimiento de botones), /health
tools/         report (local, sin mandar) · daily (Actions) · informe (local y Actions) · state-key · set-webhook
config/        watchlist.json (lista pública, validada con zod)
test/          boundaries · valuation.core · intrinsic · tables · informe · informe-page · insiders · filings · groq ·
               people · alerts · sources · daily · button · infra (sin internet)
docs/spec.md   la especificación sobre la que se itera
```

### Reglas de arquitectura (no negociables)
1. `src/core` es puro: sin `fetch`, `Date.now()`, `new Date()` sin argumento, `process.env`/`env`, `Math.random`.
   No importa de `adapters`, `app` ni `ports`. Lo verifica `test/boundaries.test.ts`: no lo debilites.
2. El tiempo entra por parámetro (`now`); en un cron se usa `event.scheduledTime`.
3. Todo servicio externo va detrás de un puerto; sus errores se clasifican con `ProviderError`.
4. Nunca recortar datos en silencio: si algo excede un límite, error explícito.
5. Sin mirar el futuro: cada cálculo usa solo datos disponibles en el momento evaluado. Tests con datos futuros basura.
6. Toda respuesta externa se valida con `zod`.
7. Cada resultado guarda la versión de los parámetros con que se calculó (`configVersion`).

## Seguridad
- Sin claves de brókers ni de trading. Solo datos públicos.
- Secretos con `wrangler secret put` o secretos de GitHub; nunca en el repo ni en `wrangler.toml`. `.dev.vars` está en `.gitignore`.
- Endpoints del Worker con `Authorization: Bearer <token>` (comparación en tiempo constante, `src/app/auth.ts`).
- No loguear tokens. Los errores de Telegram no incluyen la URL (contiene el token).
- **El repo es público**: no subir datos personales (por eso `MEMORY.md` está en `.gitignore`).
- `main` está protegida por un ruleset: solo se entra por PR, con el CI (`verificar`) en verde y la aprobación del
  code owner (`.github/CODEOWNERS`); el admin la puede saltear al mergear, pero nadie pushea directo. Los tags `v*`
  no se pueden borrar ni mover.

## Convenciones
- TypeScript estricto con `noUncheckedIndexedAccess`; sin `any`.
- Dependencias de runtime: solo `zod`. No agregar otras sin una razón fuerte (el bundle del Worker tiene que seguir chico).
- Parámetros solo en `src/core/config.ts`; ningún número mágico dentro de la lógica.
- Para decidir una regla o un umbral: fijarlo ANTES de mirar resultados y documentar en la spec por qué.
- Un cambio de comportamiento = tests nuevos o ajustados en la misma tarea.
