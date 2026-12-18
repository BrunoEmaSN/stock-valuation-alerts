# Instrucciones para Claude Code

@MEMORY.md

## Qué es
Esqueleto de un Worker de Cloudflare (planes gratuitos, costo cero) con avisos por Telegram. Lo que se construye arriba
se define en **`docs/spec.md`** (hoy: valuación de acciones, "¿está cara o barata?"). La spec manda: si algo no está ahí,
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
npx wrangler deploy --dry-run --outdir /tmp/wr-out   # verifica que el bundle compila
npm audit --omit=dev # vulnerabilidades que llegan al Worker
```
Hecho = typecheck + tests en verde (+ `wrangler deploy --dry-run` si se tocó el Worker).

## Arquitectura (puertos y adaptadores)
```
src/core/      núcleo PURO (hoy: config.ts con configVersion). La lógica de negocio va acá.
src/ports/     contratos: NotifierPort, ProviderError
src/adapters/  http (getJson con timeout, reintento y errores clasificados) · notify/telegram · d1 (D1Like)
src/app/       orquestación: auth (Bearer en tiempo constante)
src/index.ts   handlers del Worker (hoy solo /health)
test/          boundaries (pureza del núcleo) · infra · d1shim (SQLite real con las migraciones de migrations/)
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
