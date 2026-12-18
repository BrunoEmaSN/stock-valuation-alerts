# stock-valuation-alerts

Esqueleto de un Worker de Cloudflare (plan gratuito) con avisos por Telegram, organizado en puertos y adaptadores.
Lo que se construye encima se define en [`docs/spec.md`](docs/spec.md): hoy, un tablero de valuación de acciones
("¿está cara o barata frente a su historia?"). **Solo informa: no opera, no recomienda, no guarda claves.**

> El proyecto anterior (alertas de tendencia para cripto, con su validación) quedó en el tag `v0.0.1` y en la rama
> `feature/validacion-simbolos-funding`. El repo se llamaba `trading-alert-cripto` (GitHub redirige la URL vieja).

## Estructura

```
src/core/      núcleo puro (sin red, sin reloj, sin env)
src/ports/     contratos (NotifierPort, ProviderError)
src/adapters/  http · notify/telegram · d1
src/app/       orquestación (auth)
src/index.ts   Worker (hoy solo /health)
docs/spec.md   especificación
```

`src/core` no importa `adapters`, `app` ni `ports` (lo verifica `test/boundaries.test.ts`).

## Puesta en marcha

Requisitos: Node 22+ y una cuenta de Cloudflare.

```bash
npm install
npm test
npm run typecheck
cp .dev.vars.example .dev.vars   # completar; nunca subir claves reales (el repo es público)
npm run dev
```
