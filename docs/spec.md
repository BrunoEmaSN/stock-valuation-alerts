# Spec: valuación de acciones ("¿está cara o barata?")

> **Estado: borrador v0 (2026-12-17).** Documento para iterar. Lo marcado **[ABIERTA]** está por decidir y lo marcado
> **[DECIDIDA]**, ya decidido. Cada cambio de una decisión va en el historial del final, con fecha y motivo.
> Referencia: un primer prototipo de todo esto quedó en la rama `feature/validacion-simbolos-funding` (commit `30576fb`).

## 1. Objetivo

Un sistema que, para una lista de acciones elegida por el usuario, diga cada día si cada una está **cara, normal o
barata frente a su propia historia**, con los números que lo justifican, y avise por Telegram.

Es un **tablero de valuación, no una señal de compra.** La evidencia es que la valuación predice algo del rendimiento a
~10 años y casi nada del rendimiento a 1 año. El sistema tiene que decirlo en cada mensaje.

### No objetivos
- No opera, no se conecta a brókers, no maneja dinero ni claves.
- No recomienda comprar o vender.
- No predice precios.
- No reemplaza leer el informe anual: los cargos y pagos únicos solo se pueden **avisar como indicio**, no resolver.

## 2. Usuario y uso

- Un solo usuario (el dueño del repo), en Argentina, que invierte en acciones de EE.UU. y en ADRs argentinos.
- Uso esperado: mira los avisos de Telegram; cuando algo cambia de categoría, abre el informe y decide él.
- Lista chica: entre 3 y ~25 acciones. **[ABIERTA]** ¿Hace falta más?

## 3. Qué significa "cara" o "barata"

### 3.1 Regla propuesta **[ABIERTA]**
Se fija antes de mirar resultados y no se ajusta para que una acción "dé" lo que uno espera.

1. **Un múltiplo principal por empresa:**
   - **P/E** (precio / ganancia de los últimos 12 meses) en empresas estables.
   - **EV/EBITDA** en cíclicas o con impuestos erráticos (petroleras, mineras, empresas que cuentan en dólares y pagan impuestos en pesos).
2. **Historia:** el mismo múltiplo a cada cierre de ejercicio de los últimos 10 años (precio de ese día / cifras de ese ejercicio).
3. **Percentil** del múltiplo de hoy dentro de esa historia:
   - ≤ 25 %: **barata**.
   - ≥ 75 %: **cara**.
   - En el medio: **normal**.
   - Menos de 5 ejercicios válidos o múltiplo no calculable (ganancia ≤ 0): **sin datos**, con el motivo.
4. **Histéresis** de 5 puntos: para salir de "barata" o "cara" hay que cruzar el umbral más la banda. Evita avisos de ida y vuelta.

### 3.2 Contexto que se muestra pero no decide
- **Crecimiento implícito** (modelo de Gordon): crecimiento anual perpetuo que el precio da por hecho, con
  r = bono de EE.UU. a 10 años + una prima por empresa. Responde "¿qué tiene que pasar para que este precio tenga sentido?".
- Otros múltiplos: P/E, EV/EBITDA, rendimiento del flujo de caja libre y P/B.

### 3.3 Alternativas a considerar **[ABIERTA]**
- Comparar también contra **empresas del mismo sector**, no solo contra la propia historia.
- Usar la **mediana** histórica ± una banda en lugar de percentiles (con 10 puntos, los percentiles son gruesos).
- Ponderar más los años recientes.
- Cíclicas: usar el promedio de varios años de ganancias (estilo CAPE) en lugar del último año.

## 4. Datos

| Dato | Fuente propuesta | Estado |
|---|---|---|
| Balances (ganancia, EBITDA, flujo de caja, deuda, caja, acciones) | SEC EDGAR `companyfacts` (XBRL, oficial y gratuito) | Probado en el prototipo |
| Precio de hoy e historia de precios | Yahoo Finance (API de gráficos) | Funciona, pero **no es oficial**: puede cortarse sin aviso. **[ABIERTA]** buscar alternativa |
| Bono de EE.UU. a 10 años | Yahoo `^TNX` | Igual que arriba. Alternativa oficial: Tesoro de EE.UU. (sin verificar) |

### Limitaciones conocidas
- **Emisores extranjeros (20-F/40-F, como YPF):** solo el informe anual viene en XBRL; los trimestrales (6-K) no. Las
  cifras pueden tener hasta ~15 meses de atraso. Se avisa en cada mensaje.
- **La SEC exige un User-Agent con nombre y email** y pide no superar 10 pedidos por segundo.
- **Cada empresa usa conceptos XBRL distintos para lo mismo** (y los cambia con los años): hacen falta listas de
  equivalencias (us-gaap e IFRS) y "recetas" para la deuda y la caja.
- **ADRs:** hay que saber cuántas acciones representa cada unidad cotizada, y eso cambia con los desdoblamientos
  (YPF: 10:1 en ago-2026).
- **Solo dólares.** Los balances en otra moneda no se mezclan con precios en dólares.
- **Peso de los datos:** el `companyfacts` de una empresa grande pesa ~5 MB. Ver sección 5.

## 5. Dónde corre cada cosa **[ABIERTA, decisión central]**

### Restricciones (plan gratuito de Cloudflare, verificado en la documentación el 2026-12-17)
- 10 ms de CPU por ejecución, incluido el cron.
- 50 pedidos externos por ejecución.
- 5 crons por cuenta.
- Procesar los 5 MB de la SEC **no entra en 10 ms**: alguien con más CPU tiene que armar una "ficha" compacta por acción
  (~1 KB: cifras actuales + múltiplos históricos).

### Opciones
| | Cómo | A favor | En contra |
|---|---|---|---|
| **A** | GitHub Actions arma las fichas y las publica (repo, Gist o R2); el Worker las **lee** y evalúa cada día | El Worker no recibe nada; sin endpoint de subida | Fichas públicas (salvo R2) |
| **B** | GitHub Actions escribe las fichas **directo en D1** por la API de Cloudflare | Sin endpoint de subida | Token de Cloudflare con permiso de escritura guardado en GitHub |
| **C** | **Todo en GitHub Actions** (un cron diario: datos → evaluación → Telegram); el estado (categoría anterior) en D1 por API o en el repo | Lo más simple: sin Worker, sin sincronización | El horario de Actions puede atrasarse; depende de GitHub |
| **D** | Todo en el Worker con el plan pago (USD 5/mes, 30 s de CPU) | Una sola pieza, puntual | Deja de ser costo cero |
| Prototipo | GitHub Actions arma y **sube** las fichas al Worker (`POST` con token) | Ya está hecho y probado | Endpoint y token extra que mantener |

Datos del repo: es **público**, así que GitHub Actions es gratis con las máquinas estándar, y sus registros también son públicos.

## 6. Avisos (Telegram)

- **[DECIDIDA]** Aviso solo cuando una acción **cambia de categoría**, más un **resumen completo los lunes** y la primera vez.
- Cada acción muestra: categoría, precio, múltiplo principal frente a la mediana histórica y el percentil, otros
  múltiplos, crecimiento implícito y alertas de calidad de datos.
- Pie fijo: "Tablero, no señal de compra".
- **[ABIERTA]** ¿Comando `/valuacion` para pedir el resumen en el momento?
- **[ABIERTA]** ¿Avisar también cuando una acción entra en "sin datos" (p. ej. pasa a pérdida)?

## 7. Configuración

Un archivo versionado en el repo con la lista, con estos campos por acción: ticker, nombre, CIK de la SEC, múltiplo
principal, acciones por unidad cotizada y prima de riesgo.

- El repo es público, así que la lista también. **[ABIERTA]** ¿Importa?
- Los umbrales de la regla van en `src/core/config.ts`, y cada evaluación guarda la versión de los parámetros.

## 8. Alertas de calidad de datos (indicios que se muestran, no se corrigen)

- Solo datos anuales (emisor extranjero).
- Ganancia neta negativa (el P/E no aplica).
- Tasa de impuesto fuera de [0 %, 45 %]: posibles cargos o beneficios únicos.
- Flujo operativo que cambió ≥ 50 % contra el año anterior: posibles pagos o cobros únicos.
- Cantidad de acciones que cambió ≥ 5 % en un año: posible desdoblamiento o emisión (revisar el ADR).
- Datos viejos: más de 140 días (trimestrales) o 480 días (solo anual) desde el último período informado.

## 9. Criterios de aceptación

1. Con datos reales, Coca-Cola reproduce el cálculo hecho a mano el 2026-12-17: P/E ≈ 27,4, EV ≈ USD 427.700 M,
   categoría normal. Cualquier diferencia se explica.
2. Ningún cálculo usa información posterior al momento evaluado: hay tests con datos futuros basura.
3. Cada regla tiene tests de casos borde (historia corta, ganancia negativa, ADR, emisor extranjero, umbrales e
   histéresis) y una mutación a propósito que algún test detecta.
4. Una acción con datos fallidos no borra ni pisa las demás, y un día con fallas se reintenta sin repetir avisos.
5. Costo cero verificado contra los límites vigentes al momento de implementar.
6. Ningún token ni email aparece en el repo ni en los registros.

## 10. Riesgos

- Yahoo deja de responder o bloquea a Cloudflare o a GitHub.
- La SEC bloquea los pedidos (falta de User-Agent o exceso de pedidos).
- Una categoría engañosa por un cargo único no detectado. Mitigación: alertas y pie del mensaje.
- Falsa confianza en el tablero. Mitigación: el pie de cada mensaje y esta spec.

## 11. Plan de iteración (propuesto)

1. Cerrar las decisiones de las secciones 3.1, 4 (precios) y 5 (dónde corre).
2. Núcleo puro: extracción de cifras, ficha, evaluación. Tests y mutaciones.
3. Adaptadores: SEC y la fuente de precios elegida. Comando local `report` y validación contra Coca-Cola e YPF.
4. La pieza diaria según la opción elegida en la sección 5, más los avisos de Telegram.
5. Una semana en "sombra" (solo mirar los avisos) antes de darlo por bueno.

## Historial
- 2026-12-17 · v0 · borrador inicial a partir del prototipo y de los análisis a mano de Coca-Cola e YPF.
