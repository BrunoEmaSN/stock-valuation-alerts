# Spec: valuación de acciones ("¿está cara o barata?")

> **Estado: v0.25 (2026-12-22); la v0.11 está implementada en la release v1.0.0.** Documento para iterar. Lo marcado **[ABIERTA]** está por decidir y lo marcado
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
- Uso esperado: los días hábiles, entre las 8 y las 9 de Argentina (antes de que abra Wall Street), recibe por Telegram
  las novedades, si las hay. Cuando algo cambia, abre el informe y decide él.
- **[DECIDIDA]** El sistema conoce **en qué empresas está invertido** (su cartera: solo los tickers) para marcarlas,
  mostrarlas siempre y avisar con prioridad cuando una cambia de categoría. Ver sección 7: la cartera es privada.
- **Tamaño de la lista [DECIDIDA 2026-12-17]:**
  - **De 3 a 15 acciones "completas"**: evaluación con todos sus números en los mensajes.
  - **De la 16 a la 20, "solo categoría"**: se evalúan igual (misma regla, mismo estado), pero en el mensaje aparecen
    solo con su categoría (cara / normal / barata / sin datos), sin números. El detalle se pide con un botón (§6.6).
  - Las acciones de la cartera son siempre "completas": si la cartera tiene más de 15, error explícito por Telegram.
  - **Más de 20: error explícito** al cargar la lista; no se evalúa ninguna en silencio a medias (regla 4).
  - **Menos de 3, tickers repetidos o un ticker de la cartera que no está en la lista: también error** **[DECIDIDA 2026-12-17]**.
    Cualquier error de configuración: no se evalúa ninguna, se avisa por Telegram (una vez por día; el día queda procesado)
    y nunca se escribe en los registros (puede nombrar tickers de la cartera).
  - Cuáles son completas: primero las de la cartera, después el orden de la lista de seguimiento.

## 3. Qué significa "cara" o "barata"

### 3.1 Regla **[DECIDIDA 2026-12-17: historia mensual con lo que se sabía en cada momento]**
Se fija antes de mirar resultados y no se ajusta para que una acción "dé" lo que uno espera. Los números (umbrales,
banda, mínimos) son hipótesis y viven en `src/core/config.ts`.

1. **Un múltiplo principal por empresa** (se fija en la lista de seguimiento):
   - **P/E** (precio / ganancia de los últimos 12 meses) en empresas estables.
   - **EV/EBITDA** en cíclicas o con impuestos erráticos (petroleras, mineras, empresas que cuentan en dólares y pagan impuestos en pesos).
2. **Historia mensual "en el momento":** para cada fin de mes de los últimos 10 años, el múltiplo = precio de cierre de
   ese día / cifras **ya presentadas a esa fecha** (según la fecha de presentación `filed` de la SEC, no la de cierre del
   período). Se arma exactamente igual que el múltiplo de hoy, así que son comparables y no se mira el futuro.
   - Con trimestrales: últimos 12 meses con los 10-Q/10-K presentados hasta esa fecha.
   - Emisores extranjeros (solo anual): el último 20-F presentado hasta esa fecha.
   - Precio y cifras por acción ajustados por desdoblamientos de forma coherente (misma base en toda la serie).
   - **Detalles [DECIDIDA 2026-12-17]:**
     - "Ya presentadas" = presentadas **estrictamente antes** del día del precio usado: un informe presentado ese mismo día
       (quizás después del cierre) entra al día siguiente. Cuesta, como mucho, un día de atraso; nunca mira el futuro.
     - Capitalización en la base de unidades actual: precios ajustados solo por desdoblamientos de la unidad cotizada,
       más la lista de esos desdoblamientos; unidades = acciones ordinarias informadas / acciones por unidad a esa fecha ×
       desdoblamientos posteriores.
     - Las acciones por unidad cotizada pueden cambiar con el tiempo (escalones por fecha en la lista de seguimiento), para
       ADRs cuyo ratio cambia con un desdoblamiento de las ordinarias (YPF, ago-2026).
     - El EV exige deuda **y** caja informadas: si falta una, no hay EV ni EV/EBITDA (alerta), en vez de suponer 0.
3. **Meses no válidos:** un mes con ganancia (o EBITDA) ≤ 0, o sin cifras presentadas, queda **fuera** de la historia.
4. **Percentil** del múltiplo de hoy dentro de los meses válidos:
   - ≤ 25 %: **barata**.
   - ≥ 75 %: **cara**.
   - En el medio: **normal**.
   - **Sin datos**, con el motivo, si: el múltiplo de hoy no se puede calcular (ganancia ≤ 0); hay menos de **60 meses
     válidos**; o más del **20 %** de los meses de la ventana quedaron fuera (esa historia no representa a la empresa).
   - **[DECIDIDA 2026-12-17: se mantienen las dos]** Con 120 meses, el tope de 20 % excluidos exige ≥ 96 meses válidos,
     así que hoy el mínimo de 60 no decide: queda como red de seguridad si algún día cambia la ventana o el tope.
5. **Histéresis** de 5 puntos: para salir de "barata" o "cara" hay que cruzar el umbral más la banda. Evita avisos de ida y vuelta.

Por qué mensual y no por cierre de ejercicio (la versión v0): con 10 puntos anuales los percentiles van de a 10 puntos
(la histéresis casi no actúa), y comparar el múltiplo de hoy (últimos 12 meses, precio de hoy) contra "precio al cierre /
cifras de ese ejercicio" usaba cifras que ese día todavía no se habían publicado (2-3 meses después): mirar el futuro.
Con ~120 meses los percentiles son finos y cada punto se construye igual que el de hoy.

### 3.2 Contexto que se muestra pero no decide
- **[2026-12-18: fuera de los mensajes]** **Crecimiento implícito** (modelo de Gordon): crecimiento anual perpetuo que el precio da por hecho, con
  r = bono de EE.UU. a 10 años + una prima por empresa. Responde "¿qué tiene que pasar para que este precio tenga sentido?".
  Se sigue calculando y guardando en la ficha, pero no se muestra: con el valor intrínseco (§3.4) es redundante y
  agrega ruido. No interviene en el valor intrínseco.
- Otros múltiplos: P/E, EV/EBITDA, rendimiento del flujo de caja libre y P/B.

### 3.3 Alternativas para después **[DECIDIDA 2026-12-17: fuera de la v1]**
Quedan anotadas; no entran en la primera versión (las cíclicas ya usan EV/EBITDA).
- Comparar también contra **empresas del mismo sector**, no solo contra la propia historia.
- Usar la **mediana** histórica ± una banda en lugar de percentiles.
- Ponderar más los años recientes.
- Cíclicas: usar el promedio de varios años de ganancias (estilo CAPE) en lugar del último año.
- **[PROPUESTA 2026-12-18; en uso desde v0.23 solo para "quiénes son" del equipo directivo, §6.7] Indicios de texto con IA (Groq):** leer el texto de los informes (10-K, 20-F, 6-K) y devolver
  indicios que se muestran sin decidir, como las alertas de §8: cargos o ingresos únicos, cambio del ratio de un ADR. **Nunca
  como fuente de cifras**: un modelo de lenguaje puede inventar un número creíble, no tiene fecha de presentación (rompe
  "sin mirar el futuro") y no es reproducible. Detrás de un puerto, secreto `GROQ_API_KEY`, límites del plan gratuito
  verificados al implementar.

### 3.4 Valor intrínseco y margen de seguridad **[DECIDIDA 2026-12-18: DCF en dos etapas con crecimiento por fundamentales; solo contexto]**
La regla de §3.1 es **relativa** (frente a la propia historia). Esta sección agrega una estimación **absoluta**: cuánto
valdría la empresa por el flujo de caja que puede generar, y cuánto margen hay entre ese valor y el precio. Es una
**estimación**, no el valor "real": depende sobre todo del crecimiento supuesto, y por eso se muestra con su sensibilidad.
Los números son hipótesis y viven en `src/core/config.ts` (editables; cada resultado guarda `configVersion`).

1. **Rol: solo contexto.** No cambia la categoría ni dispara avisos. Se muestra en cada acción completa y en "Ver
   detalle". Después de la semana en sombra (§11.5) se decide si "barata" exige además un margen mínimo.
2. **Sin mirar el futuro:** todas las cifras son las presentadas estrictamente antes del día del precio (igual que §3.1),
   con la misma base (últimos 12 meses con trimestrales; último anual en emisores extranjeros). Por ahora se calcula
   **solo para hoy** (sin historia de márgenes).
3. **Flujo de caja libre inicial (FCF₀)** = flujo operativo − **capex de mantenimiento** − pagos en acciones
   (`ShareBasedCompensation`), de los últimos 12 meses.
   - **Solo el capex de mantenimiento [DECIDIDA 2026-12-18]**, como en el método del curso de referencia: el capex de
     expansión es una decisión de asignación de capital (se muestra en "¿dónde fue el flujo libre?"), no un costo de
     mantener el negocio. La SEC no lo separa: **[DECIDIDA 2026-12-18]** capex de mantenimiento = amortizaciones de los 12
     meses, con tope en el capex total; capex de expansión = capex total − mantenimiento. Las amortizaciones incluyen las
     de intangibles de compras (no son capex), así que en empresas que compran mucho el mantenimiento sale más alto: error
     conservador. Si la empresa no informa amortizaciones: se resta todo el capex y va una alerta. Así, la reinversión
     del punto 4 (capex − amortizaciones + capital de trabajo) es justamente el capex de expansión más el capital de
     trabajo: lo que no se resta del flujo es lo que hace crecer. Microsoft 2026: amortizaciones 34,3 de un capex de
     115,9 → flujo libre ≈ 182,9 − 34,3 − 12,4 (acciones) = 136,2 mil millones (el curso: 137,5).
   - Riesgo aceptado: el crecimiento (punto 4) sale de reinvertir, y esa reinversión ya no se resta del flujo. Es más
     optimista que restar todo el capex (en Microsoft 2026, el flujo pasa de ~67 a ~137 mil millones). Lo compensa en
     parte el margen de seguridad; se revisa en la semana en sombra.
   - Los pagos en acciones se restan porque son un costo real (diluyen) que el flujo operativo suma de vuelta. Si la
     empresa no los informa: se usa sin restarlos y con una alerta.
4. **Crecimiento de los años 1 a 10 (g₁), por fundamentales:** una empresa crece reinvirtiendo, y crece más cuanto más
   le rinde lo que reinvierte. Así no lo elige nadie a mano.
   - Resultado operativo después de impuestos (NOPAT) = resultado operativo × (1 − tasa efectiva de impuestos de los 12 meses).
   - Reinversión = capex − amortizaciones + variación del capital de trabajo **+ adquisiciones [DECIDIDA 2026-12-18,
     como el curso]**: una empresa que crece comprando otras (Amazon, Constellation) también reinvierte, y sin ellas se le
     estima menos crecimiento. Se divide por el NOPAT (no por el flujo libre como el curso) para que reinversión × ROIC
     siga siendo el crecimiento. Las adquisiciones son irregulares; la mediana de 5 años lo suaviza. Si un ejercicio no
     las informa en el concepto estándar (no compró nada, o usa uno propio como Microsoft y Amazon), van como 0 con una
     alerta que dice en cuántos. Parámetro `intrinsic.reinvestmentIncludesAcquisitions` (true). La variación del capital de trabajo sale
     del estado de flujo de caja de la SEC (aumento de cuentas a cobrar + aumento de inventarios − aumento de cuentas a
     pagar; ya verificado que NVDA, AAPL y MSFT los informan). Si falta cobrar o pagar: la reinversión va sin capital de
     trabajo y con una alerta. Inventarios es opcional (hay empresas sin inventario). En IFRS cobrar e inventarios vienen
     como "disminución (aumento)": se les da vuelta el signo.
   - Capital invertido = deuda + arrendamientos operativos (corrientes y no corrientes) + patrimonio − **valores
     negociables corrientes [DECIDIDA 2026-12-18, como el curso]** (MarketableSecuritiesCurrent, ShortTermInvestments,
     …; si no informa, 0). La caja queda adentro, como capital del negocio; los valores negociables no corrientes,
     también (el curso no los resta). Verificado con Amazon: 6.647 en 2016, igual que el curso. Antes restaba caja e
     inversiones (como el EV); sigue disponible con el parámetro `intrinsic.investedCapitalDeducts` ('cash').
     **Arrendamientos [DECIDIDA 2026-12-18]**, como el curso; si la empresa no los informa, va sin ellos.
   - Rentabilidad sobre el capital (ROIC) = NOPAT / capital invertido.
   - **Mediana de 5 años [DECIDIDA 2026-12-18]:** la tasa de reinversión salta mucho de un año a otro (Microsoft:
     35 %, 49 %, 72 % en 2024-2026). Se calcula (reinversión / NOPAT) × ROIC para cada uno de los **últimos 5 ejercicios
     anuales presentados** y se toma la mediana; hacen falta al menos 3 válidos (si no, sin valor). Decidido después de
     mirar los datos de Microsoft (con un solo año daba 21 %; con la mediana, ~15 %, cerca del 12-18 % del curso).
   - **g₁ = esa mediana, acotada a [0 %, 30 %]**. Si se acota, alerta ("crecimiento recortado al tope/piso").
   - Supuesto que hay que tener presente: que la rentabilidad de hoy se mantiene 10 años (optimista en un negocio en
     declive, pesimista en uno que recién arranca). Con el tope de 30 %, el flujo puede multiplicarse por ~13,8 en 10 años.
5. **Crecimiento perpetuo desde el año 11 (g_T): 2,5 % fijo.** Exige r > g_T; si no, sin valor (motivo).
6. **Tasa de descuento r** = bono de EE.UU. a 10 años + prima de la empresa (la `riskPremium` de la lista, la misma del
   crecimiento implícito de §3.2).
7. **Valor del patrimonio** = Σ (t = 1..10) FCF₀·(1+g₁)ᵗ / (1+r)ᵗ + [FCF₁₀·(1+g_T) / (r − g_T)] / (1+r)¹⁰.
   El flujo ya descuenta los intereses (es el flujo para el accionista), así que se compara directo con la
   capitalización, sin sumar deuda ni caja.
   - **Valor intrínseco por unidad** = valor del patrimonio / unidades (las mismas unidades de la capitalización, §3.1.2).
   - **Margen de seguridad** = (valor − precio) / valor. Negativo = el precio está por encima del valor estimado.
8. **Sensibilidad:** junto al valor se muestra el que resulta con g₁ − 3 puntos (con piso de 0 %). La diferencia de 3
   puntos es un parámetro editable en `config.ts`, para ajustarla en la semana en sombra.
9. **Sin valor**, con el motivo, si: FCF₀ ≤ 0; falta el resultado operativo, el capex, la deuda, la caja o el patrimonio;
   el capital invertido o el NOPAT son ≤ 0; no hay tasa del bono; o r ≤ g_T.
10. **Formato** (acción completa y "Ver detalle"), por ejemplo:
    `Valor intrínseco: USD 123,00 (margen +18 %) · con 3 pts menos de crecimiento: USD 98,00`
    `Crecimiento 10 años: 14,6 % (mediana de 5 años; reinversión 35 %, ROIC 34 %) · tasa 8,0 %`
    - La reinversión y el ROIC son medianas para mostrar: el crecimiento es la mediana de los productos, así que no
      tiene por qué coincidir con el producto de esas dos.
    - Sin el texto de sensibilidad si el crecimiento ya está en el piso; "recortado desde X %" si se acotó.
    - En el grupo "Sin cambios", la línea compacta suma el margen. Sin valor: `Valor intrínseco: sin valor (motivo)`.
    - **Para no meter ruido**, las demás alertas del cálculo (pagos en acciones, amortizaciones o capital de trabajo
      sin informar, impuestos al 21 %) no van en Telegram: se guardan en la ficha y se muestran en el informe (§6.7).
11. **Datos (Microsoft verificado 2026-12-18):** ventas, EBIT e impuestos de la SEC coinciden con el curso. Se agregan los conceptos de pagos en acciones, capital de trabajo, arrendamientos operativos y tasa de impuestos a las
    equivalencias de §4. Microsoft no informa las amortizaciones con los nombres actuales (usa `Depreciation`): se suma
    como alternativa (hoy su EBITDA da vacío, sin efecto porque su múltiplo es P/E).
12. **[DECIDIDA 2026-12-18]** Tasa de impuestos fuera de [0 %, 45 %] (ya es alerta de §8): se usa 21 % (tasa federal
    de EE.UU.) como parámetro, para que un cargo único no deforme el NOPAT.

13. **[DECIDIDA 2026-12-18] Informe con tablas, solo a pedido** (no diario): ver §6.7. En Telegram queda una línea por
    acción (precio, valor, margen y sensibilidad); las tablas de 10 años van en el informe.

**Fuera de esta sección:** ningún dato sale de una IA. Ver §3.3 (uso de Groq para indicios de texto).

## 4. Datos

### 4.1 Fuentes **[DECIDIDA 2026-12-17: varias fuentes por dato, en orden, detrás de un puerto]**
Si una fuente no responde o su respuesta no pasa la validación (`zod`), se prueba la siguiente. Cada resultado guarda
de qué fuente salió. Si ninguna responde, esa acción queda en "sin datos" ese día (no se inventa ni se reusa en silencio).

| Dato | Orden de fuentes | Probado (2026-12-17): máquina del usuario / GitHub Actions |
|---|---|---|
| Balances (ganancia, EBITDA, flujo de caja, deuda, caja, acciones), con su fecha de presentación (`filed`) | 1. SEC EDGAR `companyfacts` (oficial). Sin alternativa gratuita equivalente: si falla, "sin datos" y se reintenta al día siguiente | Sí / sí |
| Precio de hoy e historia mensual de 10 años | 1. Yahoo (API de gráficos, no oficial, sin clave) · 2. Alpha Vantage `TIME_SERIES_MONTHLY_ADJUSTED` (clave gratuita; ~25 pedidos/día según terceros: alcanza para 15 acciones con 1 pedido cada una) · 3. Tiingo (clave gratuita; ~1.000 pedidos/día según terceros) | Yahoo: sí / sí, **pero solo con un User-Agent de navegador** (con el de curl, 429). Alpha Vantage: sí / sí, con la clave `demo` (solo IBM); con clave propia, sin probar. Tiingo: sin probar (pide clave) |
| Bono de EE.UU. a 10 años | 1. Tesoro de EE.UU. (CSV oficial de tasas diarias, columna "10 Yr") · 2. Yahoo `^TNX` | Tesoro: sí / sí. Yahoo `^TNX`: sí / sí |

Descartadas: **FRED** `DGS10` (no responde desde GitHub: error HTTP/2 y, con HTTP/1.1, sin respuesta en 30 s; probado
dos veces el 2026-12-17/18); **Stooq** (desde 2026 pide clave por captcha y bloquea pedidos automáticos: verificado, devuelve una página
de verificación); **Finnhub** (sin historia de precios en el plan gratuito, según terceros).

**[ABIERTA 2026-12-17] Alpha Vantage no encaja.** `TIME_SERIES_MONTHLY_ADJUSTED` trae el cierre sin ajustar y el
ajustado por dividendos, pero **no los desdoblamientos**, y la regla exige precio ajustado solo por desdoblamientos (o
sin ajustar con la cantidad de acciones de ese momento, que la SEC informa con hasta un trimestre de atraso respecto
del desdoblamiento). La serie diaria con coeficiente de desdoblamiento sería de pago (según su documentación; sin
verificar). Propuesta: sacarla y dejar precios = Yahoo → Tiingo (Tiingo trae `splitFactor` diario; implementado, sin
probar con clave real). Implementado hoy: Yahoo y Tiingo.

**Prueba del 2026-12-17 (máquina de desarrollo):** Yahoo respondió **429 a todo** (con User-Agent de navegador, en
`query1` y `query2`, con cookie), aunque el mismo día había respondido desde la máquina del usuario y desde GitHub. No
se sabe si es un bloqueo temporal de esa IP: refuerza la necesidad de una segunda fuente con clave (Tiingo).

Reglas de precio:
- **Nunca usar precios ajustados por dividendos** (el "adjusted close"): bajan los precios viejos y deforman el múltiplo
  histórico. Solo ajuste por desdoblamientos, o precio sin ajustar con la cantidad de acciones de ese momento (coherente).
- Las claves de Alpha Vantage y Tiingo van como secretos de GitHub (`ALPHAVANTAGE_KEY`, `TIINGO_KEY`), opcionales: sin
  clave, esa fuente se saltea.
- Los límites de los planes gratuitos se vuelven a verificar al implementar (§9.5): los de arriba vienen de comparativas
  de terceros, no de las páginas de precios.

### Limitaciones conocidas
- **Emisores extranjeros (20-F/40-F, como YPF):** solo el informe anual viene en XBRL; los trimestrales (6-K) no. Las
  cifras pueden tener hasta ~15 meses de atraso. Se avisa en cada mensaje.
- **La SEC exige un User-Agent con nombre y email** y pide no superar 10 pedidos por segundo.
- **Cada empresa usa conceptos XBRL distintos para lo mismo** (y los cambia con los años): hacen falta listas de
  equivalencias (us-gaap e IFRS) y "recetas" para la deuda y la caja.
- **ADRs:** hay que saber cuántas acciones representa cada unidad cotizada, y eso cambia con los desdoblamientos
  (YPF: 10:1 en ago-2026).
- **Solo dólares.** Los balances en otra moneda no se mezclan con precios en dólares.
- **YPF (verificado 2026-12-17):** sus cifras en USD en XBRL empiezan en ~2020 (antes, en pesos): con la regla de 10
  años da "sin datos" (demasiados meses fuera) hasta juntar historia. Su ganancia neta 2025 fue negativa (USD −826 M),
  así que el P/E tampoco aplica: por eso usa EV/EBITDA. El desdoblamiento de ago-2026 todavía no aparece en la SEC (el
  último 20-F, de mar-2026, informa 393 M de acciones): se verá en el próximo y lo marcará la alerta de acciones.
- **[PENDIENTE 2026-12-18] ETFs (p. ej. SPY):** no presentan balances de empresa en la SEC (`companyfacts` da 404): con
  la regla actual no se pueden evaluar. Quedan fuera de la lista hasta definir cómo valuarlos (p. ej., P/E del índice).
- **[PENDIENTE 2026-12-18] Varias clases de acciones (p. ej. Alphabet: A, B y C):** no informan el total en
  `dei:EntityCommonStockSharesOutstanding` (lo informan por clase, con dimensiones, que `companyfacts` no trae), así que
  la capitalización no se puede calcular y da "sin datos". Propuesta: usar como respaldo el promedio ponderado de
  acciones diluidas del estado de resultados. Mientras tanto, GOOGL queda fuera de la lista.
- **Peso de los datos:** el `companyfacts` de una empresa grande pesa ~5 MB. Ver sección 5.

## 5. Dónde corre cada cosa **[DECIDIDA 2026-12-17: todo en GitHub Actions]**

### Diseño
Un único workflow diario de GitHub Actions hace todo: baja los balances de la SEC y los precios, arma las fichas,
evalúa, manda el Telegram y guarda el estado (último día procesado, última categoría de cada acción y fecha del último mensaje).
El Worker no evalúa nada: solo atiende el botón "Ver detalle" (§6.6) y, si hace falta, el respaldo de §12. D1 queda
en el esqueleto sin uso.

- **Horario [DECIDIDA]:** de **lunes a viernes**, entre las **8 y las 9 de Argentina** (11:00-12:00 UTC; Argentina no
  cambia de hora). Wall Street abre a las 11:30 de Argentina en el invierno de EE.UU. y a las 10:30 en su verano: queda
  1 h 30 a 2 h 30 para leer el aviso. Se evalúa con el **cierre del día hábil anterior**.
  - Dos disparos: **08:17 y 08:47** de Argentina (`17,47 11 * * 1-5` en UTC), en minutos alejados de la hora en punto.
    El segundo solo trabaja si el primero no terminó (el estado guarda el día ya procesado). Si GitHub atrasa la corrida
    más allá de las 9, el aviso sale igual, marcado como atrasado.
  - Los fines de semana no corre. Los feriados de EE.UU. corre igual, sin daño: los precios no cambian, así que no hay novedades.
- **Fichas:** se rearman en cada corrida, así que un informe nuevo entra al día siguiente. Hay una ficha por acción con
  sus cifras actuales y sus múltiplos históricos.
- **Corrida a mano:** botón "Run workflow" (también desde la app de GitHub). Reemplaza a un comando de Telegram.
- **Local:** el mismo código corre en la máquina del usuario (`report`), sin mandar nada.

### Por qué (frente a las alternativas)
| | Cómo | Por qué no |
|---|---|---|
| A | Actions publica las fichas y el Worker las lee | Dos piezas que coordinar, sin ventaja para un aviso diario |
| B | Actions escribe en D1 por API | Token de Cloudflare con permiso de escritura guardado en GitHub |
| D | Todo en el Worker con plan pago | Deja de ser costo cero |
| Prototipo | Actions sube las fichas al Worker | Endpoint y token extra que mantener |

Restricción que descartó al Worker solo: plan gratuito = 10 ms de CPU por ejecución, 50 pedidos externos, 5 crons por
cuenta (documentación de Cloudflare, 2026-12-17). Los ~5 MB de la SEC no entran en 10 ms.

### Ventajas
- Una sola pieza: sin endpoint, sin token de subida, sin sincronización.
- Sin límite práctico de CPU; datos frescos (se rearman todos los días; ~125 MB diarios con 25 acciones, dentro del uso
  aceptable de la SEC: < 10 pedidos por segundo).
- Gratis (repo público, máquinas estándar). Secretos ocultos en los registros.
- El mismo código local y en Actions.

### Desventajas y mitigaciones
| Riesgo | Mitigación |
|---|---|
| El cron se atrasa o, con carga alta, GitHub descarta la ejecución | Minutos alejados de la hora en punto (:17 y :47) y dos disparos. Un día perdido se compensa al siguiente (se compara contra la última categoría guardada). |
| **Repo público: los crons se desactivan tras 60 días sin actividad** (falla en silencio). Que el cron corra NO cuenta como actividad. | Cada corrida hace un commit del estado (al menos guarda el día procesado), que probablemente cuenta como actividad (**sin verificar**). Además, el mensaje mensual garantizado (sección 6) funciona como testigo: si pasa un mes sin ningún mensaje, algo se cortó. |
| Registros públicos | Registros mínimos ("OK, N acciones"), sin cifras ni categorías. La lista ya es pública. |
| Sin comandos instantáneos por Telegram | Botón "Run workflow". |
| Yahoo o la SEC podrían bloquear las máquinas de GitHub | **Sin verificar**: probarlo en la primera corrida. La SEC respondió desde la máquina del usuario. |
| Dependencia de GitHub | Aceptable para un tablero no crítico. |

### Estado entre corridas **[DECIDIDA: JSON en una rama `estado`]**
Contenido: último día procesado, última categoría de cada acción de la lista y fecha del último mensaje enviado.
**Nunca incluye la cartera.**

**Parte pública y parte privada [DECIDIDA 2026-12-17].** Las fechas de los mensajes, cruzadas con el historial público
de categorías, delatarían la cartera (un mensaje el día en que solo una acción pasó a "cara" dice que es tuya). Por eso:
- **Pública, en claro:** categorías, último día procesado, mes del último control del mensual, contador de fallas.
- **Privada, cifrada** (AES-GCM, clave en el secreto `STATE_KEY`): fechas del último mensaje y todo lo de los mensajes
  enviados, incluidos los `message_id` y horas de envío de los botones (§6.6). El Worker, que quita los botones, necesita
  la misma clave como secreto de Cloudflare.
- Prueba: con y sin cartera, el estado público que deja una corrida es idéntico.
- **Archivos en la rama `estado` [DECIDIDA 2026-12-17]:** `public.json` (parte pública), `private.enc` (parte privada,
  `v1:` + base64 de iv ‖ cifrado) y `fichas.json` (última evaluación de cada acción de la lista, para "Ver detalle"; si
  una acción no respondió, conserva la anterior). Clave nueva: `npm run state-key`. Los mensajes con botones quedan
  anotados 48 h (después ya no hay botones que quitar).
- **Orden de una corrida:** leer estado → evaluar → mandar → guardar. Si un envío a Telegram falla, la corrida falla sin
  guardar y el segundo disparo reintenta: puede repetir un mensaje, pero nunca pierde un aviso.
| Opción | A favor | En contra |
|---|---|---|
| **JSON en una rama aparte `estado`**, con commit del workflow (`GITHUB_TOKEN` con `contents: write`) | Simple, sin credenciales extra. Historial de categorías auditable. Probable actividad contra la desactivación. | Público; un commit por día (fuera de `main`) |
| Artefacto de Actions | Sin commits | Máximo 90 días; leerlo desde la corrida siguiente es engorroso |
| Caché de Actions | Sin commits | Se borra a los 7 días sin uso; no sirve para estado |
| D1 por la API de Cloudflare | Privado | Token de Cloudflare con escritura en GitHub |

Si el estado se pierde, la consecuencia es benigna: llega, por única vez, un resumen completo de más.

### Secretos (en GitHub)
`TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `SEC_USER_AGENT` ("Nombre email", lo exige la SEC), `PORTFOLIO` (tickers de
la cartera separados por coma, p. ej. `KO,YPF`) y `STATE_KEY` (clave de la parte privada del estado). Opcionales:
`ALPHAVANTAGE_KEY`, `TIINGO_KEY`.
En Cloudflare (Worker del botón): `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, `STATE_KEY` (y,
opcional, `TELEGRAM_ALLOWED_USER_ID`). La URL de la rama `estado` es una variable pública en `wrangler.toml`.

## 6. Avisos (Telegram) **[DECIDIDA 2026-12-17: solo novedades + mensaje mensual garantizado; 2026-12-22: + testigo diario silencioso]**

Reemplaza la decisión anterior (cambios + resumen de los lunes).

1. **Novedades** (mensaje ese mismo día, con todas las del día juntas):
   - una acción de la lista **entra en "barata"**;
   - una acción **de tu cartera cambia de categoría**, cualquiera que sea el cambio (por ejemplo, pasa a "cara");
   - una acción de tu cartera **pasa a "sin datos"** (pérdidas, datos viejos o un desdoblamiento sin resolver).
   El resto de los cambios (una acción que no tenés y que pasa a "cara", etc.) se guarda sin avisar.
   - **Aviso aparte [DECIDIDA 2026-12-17]:** cuando una acción que no tenés **sale de "barata"**, llega un mensaje
     separado el mismo día, **silencioso** (Telegram `disable_notification`: sin sonido ni vibración). No cuenta para el
     mensaje mensual garantizado como "novedad", pero sí como mensaje enviado.
2. **Mensaje mensual garantizado:** el primer día hábil de cada mes, si en los **30 días anteriores no salió ningún
   mensaje**, llega uno con este formato:
   - "Nada nuevo: ninguna acción de tu lista está barata" (o las que lo están);
   - el estado de cada empresa de tu cartera;
   - la acción más cerca de entrar en "barata".
   Sirve de resumen y de testigo de que el sistema sigue vivo. Así nunca pasan más de ~30 días sin un mensaje.
   - **Precisión [DECIDIDA 2026-12-17]:** sale en la **primera corrida programada del mes** (normalmente el primer día
     hábil; si ese día falló, el siguiente) y los 30 días cuentan **cualquier mensaje salvo un mensual anterior**. Con la
     regla literal, un mensual el 2 de febrero bloquearía el de marzo (28 días) y pasarían ~60 días. La corrida a mano no
     consume el control del mes.
   - Si ese día también hay novedades, sale **un solo mensaje**: el resumen, con las novedades arriba.
   - **Testigo diario [DECIDIDA 2026-12-22]:** si una corrida programada evaluó y no hay ningún otro mensaje, llega uno
     corto y **silencioso**: "✅ Sin novedades — cierre del …", cuántas acciones se evaluaron y cuáles no respondieron. Así,
     un día hábil sin ningún mensaje significa que la corrida falló o no se ejecutó (antes, los dos casos se veían igual).
     **No** cuenta para los 30 días del mensual: si contara, el resumen mensual no saldría nunca. Un cambio que se guarda
     sin avisar (punto 1) no es una novedad. Si no respondió ninguna fuente, no sale (vale el punto 3).
3. **Errores:** si una corrida no puede evaluar (la SEC o Yahoo caídos), no manda novedades falsas. Si falla 3 días
   hábiles seguidos, manda un único aviso de problema.
   - **[DECIDIDA 2026-12-17]** Una acción cuyas fuentes no respondieron **no** pasa a "sin datos" (eso dispararía un
     aviso falso de la cartera): conserva su última categoría, no avisa, se compara de nuevo al día siguiente y figura
     como "sin actualizar hoy" en el resumen. Si no respondió ninguna, el día no queda procesado (el segundo disparo
     reintenta) y suma al contador de fallas (una vez por día). La corrida a mano que no puede evaluar lo dice siempre.
   - Mensajes de más de 4096 caracteres (límite de Telegram): se parten por bloques, sin cortar una acción; nunca se recortan.
4. **Formato [DECIDIDA 2026-12-17: ordenado por urgencia]:** el mensaje agrupa las acciones según cuánto conviene
   revisarlas y qué riesgo hay en no mirarlas. Cada grupo lleva en el título cuántas tiene, y solo aparece si tiene alguna:
   1. 🔴 **Revisar hoy (N)** — de tu cartera: pasa a "sin datos" (pérdidas, datos rotos) o pasa a "cara".
   2. 🟠 **Para mirar (N)** — de tu cartera: cualquier otro cambio de categoría; de toda la lista: entra en "barata".
   3. ⚪ **Sin cambios (N)** — solo en el mensaje mensual y en la corrida a mano: el resto, en una línea por acción.

   Dentro de cada grupo: primero la cartera (💼), después por percentil más extremo (más lejos de 50 %). Las acciones
   16-20 van al final de su grupo, solo con la categoría. "Revisar" no es "vender" ni "comprar": es abrir el informe.
   Cada acción "completa" muestra categoría, precio, múltiplo principal frente a la mediana histórica y el percentil,
   valor intrínseco con margen (§3.4) y alertas de calidad de datos.
   Pie fijo: "Tablero, no señal de compra". Se dice "barata frente a su historia", no "para invertir": que una acción
   esté barata no la convierte en buena compra (ver los casos de YPF y de las cíclicas).
5. **Corrida a mano:** botón "Run workflow" de GitHub (también desde la app). Siempre manda el resumen completo.
6. **Botón "Ver detalle" [DECIDIDA 2026-12-17]** en cada acción 16-20 (botón de Telegram bajo el mensaje). Al tocarlo
   llegan sus números (los mismos que una acción completa).
   - Lo atiende el **Worker** (webhook de Telegram): GitHub Actions no puede recibir botones. El Worker lee la ficha ya
     calculada que el workflow dejó en la rama `estado` (datos públicos, nunca la cartera) y responde. No recalcula ni
     baja nada de la SEC (entra en los 10 ms de CPU; a verificar al implementar).
   - Seguridad: el webhook exige el `secret_token` de Telegram (encabezado `X-Telegram-Bot-Api-Secret-Token`) y solo
     responde al `TELEGRAM_CHAT_ID` configurado.
   - La respuesta dice de qué día son los números (los de la última corrida).
   - **Vencimiento [DECIDIDA 2026-12-17]: los botones desaparecen a las 5 h** de enviado el mensaje (parámetro en
     `src/core/config.ts`). El mensaje queda; solo se le quitan los botones (`editMessageReplyMarkup` de Telegram).
     - Al enviar, el workflow guarda en la rama `estado` el `message_id` y la hora de envío, **en la parte privada cifrada**
       (§5: las horas de envío delatarían la cartera).
     - **Cron del Worker** (1 de los 5 crons gratuitos de la cuenta), cada hora entre las 13 y las 15 de Argentina: a
       los mensajes con 5 h o más que todavía tienen botones se los quita. El respaldo de §12 usa otro cron (2 de 5 en total).
     - **Respaldo al tocar:** si el cron falló y se toca un botón vencido, el Worker no muestra el detalle, responde
       "Venció (pasaron más de 5 h)" y quita los botones en ese momento. Así el vencimiento se cumple siempre.
     - **Verificado (2026-12-17, documentación de la Bot API):** no hay límite de tiempo para editar los botones de un
       mensaje propio del bot (el de 48 h es para borrar mensajes y para mensajes de negocios).
   - **Implementación [2026-12-17]:**
     - El control al tocar usa la fecha de envío que Telegram manda en el toque (`message.date`; 0 = mensaje
       inaccesible, se trata como vencido): no necesita el estado. El cron sí: lee `private.enc` de la rama `estado` (raw
       de GitHub) con `STATE_KEY`. Como el Worker no puede escribir el estado, un mensaje ya limpio se reintenta cada hora
       y Telegram lo rechaza sin daño; pasadas 48 h deja de intentarse.
     - Cron: `0 16-18 * * *` (13, 14 y 15 de Argentina, todos los días). Webhook: `npm run set-webhook`.
     - **[A CONFIRMAR]** Si está `TELEGRAM_ALLOWED_USER_ID`, además del chat se exige ese usuario (opcional).
     - El Worker valida con zod lo que lee de GitHub: el bundle pasó de ~1 KiB a ~790 KiB (126 KiB comprimido), casi
       todo zod. **Sin verificar** que entre en los 10 ms de CPU del plan gratuito: medir en la semana en sombra; si no
       entra, pasar esos esquemas a `zod/mini`.

7. **[DECIDIDA 2026-12-18] Informe con tablas, solo a pedido (§3.4.13).** Nada se genera a diario: una plantilla fija
   y los datos se calculan solo cuando se piden.
   - **Plantilla:** una sola página HTML en el repo, servida por el Worker en `/informe` (texto fijo, sin cálculo: no
     pesa en los 10 ms de CPU). Cambia solo cuando cambia el código. Al abrirse lee los datos del informe y arma las tablas.
   - **Pedido:** comando `/informe MSFT` en Telegram → el Worker (mismo control de chat y `secret_token` que el botón)
     lanza el workflow `informe` con la API de GitHub (secreto nuevo en el Worker: un token de grano fino con permiso solo
     de Actions en este repo) → el workflow baja la SEC y el precio, calcula y guarda `informes/<TICKER>.json` en la rama
     `estado` → manda por Telegram el enlace. Demora estimada: 1-2 minutos. Respaldo: "Run workflow" en GitHub con el ticker.
   - **Privacidad:** los pedidos son públicos (registros de Actions y commits). Para no delatar qué acción interesa
     (puede ser de la cartera): el ticker viaja cifrado con `STATE_KEY` y cada pedido regenera los informes de **toda**
     la lista.
     - **Implementado (2026-12-18):** workflow `.github/workflows/informe.yml` (parámetro `pedido`: vacío = toda la
       lista; `v1:…` = cifrado desde el Worker; un ticker a la vista = corrida a mano, queda en los registros) y
       `npm run informe -- --ci`. El ticker se rellena hasta 10 caracteres antes de cifrar (el largo del texto cifrado
       no delata el del ticker) y el IV aleatorio hace que dos pedidos iguales no se puedan relacionar. El registro solo
       muestra conteos. Un ticker de fuera de la lista deja su `informes/<TICKER>.json` en la rama pública: se sabe que
       alguien lo pidió, pero no puede ser de la cartera (que está dentro de la lista).
     - Sin precio (fuentes caídas), el informe sale igual con las tablas, sin evaluación ni valor intrínseco.
     - El diario y el informe suben a `estado` archivos distintos: si uno subió en el medio, el otro hace rebase y
       reintenta (3 veces). Probado en local con clones superficiales como los de Actions.
     - Local: `npm run informe -- MSFT` muestra las tablas en la terminal y guarda `.informes/MSFT.json` (solo el pedido).
   - **Página y comando (implementado 2026-12-18):**
     - El Worker **arma la página del lado del servidor** (`src/core/report-page.ts`, TypeScript testeado) en vez de
       mandar JavaScript al navegador: sin una línea de script, todo escapado, CSP `default-src 'none'; style-src 'self'`.
       Lee `informes/<TICKER>.json` del commit que trae el enlace (`?t=MSFT&v=<commit>`): el raw de GitHub tiene ~5 min
       de caché y con el commit nunca se ve una versión vieja. Valida con zod.
     - `/informe TICKER` (también `/informe@bot` y clases con punto): mismo control de chat y usuario que el botón; el
       Worker cifra el ticker y lanza el workflow con la API de GitHub (`GITHUB_DISPATCH_TOKEN`, permiso solo de
       Actions). Otro comando = ayuda. Sin token, el comando no hace nada.
     - El workflow contesta por Telegram después de subir la rama: enlace al commit, "la SEC no conoce el ticker" o "no
       pude bajar los balances"; si la corrida falla, un aviso genérico. Necesita la variable de GitHub `WORKER_URL`.
     - El webhook de Telegram ahora recibe también `message` (hay que volver a correr `npm run set-webhook`).
     - CPU (medido en Node, no en Cloudflare): validar + armar ~0,6 ms por página ya en caliente; la primera vez en un
       isolate nuevo, ~20 ms (zod y `Intl` se inicializan). **Sin verificar** cómo lo cuenta Cloudflare contra los 10 ms:
       medir con los registros del Worker. Plan B: que el workflow guarde también el HTML ya armado y el Worker solo lo
       sirva (sin CPU).
     - Montos en miles de millones, millones o dólares según el tamaño de la empresa.
   - **Gestión del capital y medianas (decidido 2026-12-18, a partir del curso de referencia):**
     - "¿Dónde fue el flujo libre?" suma una columna **Mediana** (de los años mostrados). La del total es la mediana de
       los totales de cada año, no la suma de las medianas.
     - Sección nueva **Gestión del capital**, por año y con mediana: deuda neta (deuda − caja, sin arrendamientos),
       deuda neta / EBITDA, cobertura de intereses (EBIT / intereses) y pagos en acciones / ganancia neta; más la
       variación de las acciones diluidas (dilución o recompras). Con divisor ≤ 0, "—". **Sin umbrales de "bueno" o
       "malo"**: son cifras para leer, no reglas, y no cambian el valor intrínseco ni la categoría.
     - Adquisiciones: Microsoft y Amazon (y otras grandes) las informan con un concepto propio, que `companyfacts` no
       trae (solo publica las taxonomías estándar). Si ningún año tiene el dato, la página lo avisa (el total puede
       quedar corto). Leerlo exigiría bajar el XBRL completo de cada 10-K: fuera por ahora.
     - El informe pasa a `v: 2`; los guardados como `v: 1` no se leen (la página dice que se pida de nuevo).
     - Decidido 2026-12-18 (§3.4.4, v0.22): el crecimiento suma las adquisiciones y el capital invertido resta solo los
       valores negociables, como el curso. Las tablas usan las mismas cuentas (informe `v: 3`).
   - **Equipo directivo (decidido 2026-12-18, a partir del curso: "buscamos hechos, no palabras"):** sección nueva del
     informe, solo contexto (no cambia valor ni categoría), sin umbrales de "bueno" o "malo".
     1. **Compras y ventas de los directivos (formulario 4 de la SEC):** últimos 12 meses (presentados antes de la fecha
        del informe). Solo compras (código P) y ventas (S) en el mercado; quedan fuera las acciones que da la empresa
        (A), ejercicios de opciones (M), ventas para pagar impuestos (F), regalos (G) y el resto. Las ventas de un plan
        programado (casilla 10b5-1 del formulario) se muestran aparte. Por directivo: nombre, cargo, comprado y vendido
        (acciones y USD) y las acciones que le quedan según su último formulario. Total de los que tienen acciones como
        % de las acciones en circulación (solo los que presentaron formularios en el período: lo dice la página).
        Medido con Microsoft: 139 formularios en 12 meses (NVIDIA 81); se bajan uno por uno respetando el límite de la
        SEC (10 pedidos por segundo). Si son más que `insiderMaxFilings`, error explícito en la sección (no se recorta).
     2. **Cambios en la dirección (formulario 8-K, ítem 5.02):** altas, bajas y remuneración de directivos, con fecha y
        enlace al documento. Sale del listado de presentaciones de la SEC (trae los ítems), sin leer el texto.
     3. **Quiénes son (IA, Groq):** nombre, cargo y trayectoria del CEO y del director financiero, con las fuentes que el
        modelo abrió de verdad (se toman de la respuesta de la búsqueda, no del texto que escribe). Marcado como
        "generado por IA". **Sin noticias recientes ni afirmaciones negativas** ("no hubo escándalos"): en la prueba del
        2026-12-18 (Microsoft) el modelo leyó solo Wikipedia y dio como "últimos 12 meses" hechos de 2024. Modelo
        `openai/gpt-oss-120b` con `browser_search` (`groq/compound` se dio de baja el 21/09/2026). Plan gratuito
        verificado el 2026-12-18: 10 pedidos/min, 100/día, 8.000 tokens/min, 200.000/día; la prueba usó ~12.000 tokens.
        Como la trayectoria cambia poco, se reutiliza la del informe anterior si tiene menos de `profileMaxAgeDays`
        días (ahorra cupo). Se hace para toda la lista, igual que los informes, para que el contenido de la rama no
        delate cuál se pidió. Si Groq falla, la sección lo dice y el resto del informe sale igual.
   - **Contenido:** arriba, solo precio, valor intrínseco, margen y sensibilidad. Debajo, plegadas, las tablas de 10
     años de la SEC: resultados (ventas, EBITDA, EBIT, márgenes, beneficio por acción, acciones diluidas), retorno sobre
     el capital invertido (ROIC, tasa de reinversión, medianas), flujo de caja libre (capex de mantenimiento y de
     expansión, capital de trabajo), "¿dónde fue el flujo libre?" (capex de expansión, adquisiciones, recompras, deuda
     neta, dividendos, en % del flujo libre) y el DCF (10 años proyectados, valor terminal, descuento). Cada informe
     muestra su fecha.
   - **Cómo se arman las tablas [2026-12-18, implementado en `src/core/valuation/tables.ts`]:** últimos 10 ejercicios
     anuales presentados (las variaciones del primero usan uno más, que no se muestra; solo contra el ejercicio
     inmediatamente anterior). Mismas cuentas que el valor intrínseco (flujo libre, capex de mantenimiento, ROIC,
     reinversión), así que nunca se contradicen. Un dato que la SEC no trae se muestra "—", nunca 0.
     - Beneficio por acción = ganancia neta / acciones diluidas (calculado: la SEC lo da en USD/acción, que no se lee).
     - Deuda neta amortizada = deuda del año anterior − deuda del año (balance), para no sumar dos veces los conceptos
       de emisión y pago, que cada empresa informa distinto.
     - El total de "¿dónde fue?" suma lo que hay. Microsoft informa las adquisiciones con un concepto propio (no
       estándar): quedan en "—" y su total sale bajo.
     - Las medianas de la tabla son de 10 años; el crecimiento del valor intrínseco usa 5 (el informe lo aclara).
     - Verificado con Microsoft contra el curso: ventas, EBIT, impuestos, recompras, dividendos y flujo libre 2026
       (136,2 frente a 137,5) coinciden; el EBITDA sale algo más bajo (Microsoft solo informa `Depreciation` en el
       estándar) y el ROIC de 2018-2021 más alto (otra definición del capital invertido).
   - **Cualquier ticker de la SEC [DECIDIDA 2026-12-18]**, no solo los de la lista (sirve para explorar antes de
     agregar). El CIK sale del listado público de la SEC (`company_tickers.json`); para uno de fuera de la lista se usan
     los valores por defecto (P/E, 1 acción por unidad, prima por defecto) y el informe lo dice.

## 7. Configuración

- **Lista de seguimiento (pública, en el repo):** por acción, ticker, nombre, CIK de la SEC, múltiplo principal, acciones
  por unidad cotizada y prima de riesgo.
- **Cartera (privada) [DECIDIDA]:** solo tickers, en el secreto de GitHub `PORTFOLIO`.
  - Cada ticker de la cartera tiene que estar en la lista de seguimiento. Si falta, el problema se avisa por Telegram y
    nunca se escribe en los registros.
  - La cartera **nunca** aparece en el repo, en la rama `estado` ni en los registros de Actions, que son públicos. Solo
    llega a Telegram.
  - Para cambiarla se edita el secreto.
  - Límite aceptado: la lista pública incluye tus empresas entre otras, pero no dice cuáles tenés.
- Los umbrales de la regla van en `src/core/config.ts`, y cada evaluación guarda la versión de los parámetros.

## 8. Alertas de calidad de datos (indicios que se muestran, no se corrigen) **[DECIDIDA 2026-12-17]**

- Solo datos anuales (emisor extranjero).
- Ganancia neta negativa (el P/E no aplica).
- Tasa de impuesto fuera de [0 %, 45 %]: posibles cargos o beneficios únicos.
- Flujo operativo que cambió ≥ 50 % contra el año anterior: posibles pagos o cobros únicos.
- Cantidad de acciones que cambió ≥ 5 % en un año: posible desdoblamiento o emisión (revisar el ADR).
- Datos viejos: más de 140 días (trimestrales) o 480 días (solo anual) desde el **fin** del último período informado.
  Se mide así (y no desde la fecha de presentación) porque lo que importa para valuar es qué tan vieja es la información.

## 9. Criterios de aceptación

1. Con datos reales, Coca-Cola reproduce el cálculo hecho a mano el 2026-12-17: P/E ≈ 27,4 y EV ≈ USD 427.700 M.
   **Parcial (2026-12-17):** con las cifras de la SEC (ganancia 12 meses USD 14.629 M al 2026-10-02, deuda 41.619 M,
   caja 13.685 M, 4.301,9 M de acciones), un P/E de 27,4 da EV = USD 428.769 M (+0,25 %); la diferencia probablemente
   está en qué partidas de deuda o caja se sumaron a mano. Falta repetirlo con el precio real (Yahoo dio 429).
   Cualquier diferencia se explica. La categoría no es un objetivo: es la que dé la regla de §3.1 (el "normal" del
   cálculo a mano salió del método por cierres de ejercicio, ya descartado), y se explica.
2. Ningún cálculo usa información posterior al momento evaluado: hay tests con datos futuros basura.
3. Cada regla tiene tests de casos borde (historia corta, ganancia negativa, meses excluidos, cifras presentadas
   después del fin de mes, ADR y desdoblamientos, emisor extranjero, umbrales e histéresis) y una mutación a propósito que algún test detecta.
4. Una acción con datos fallidos no borra ni pisa las demás, y un día con fallas se reintenta sin repetir avisos.
5. Costo cero verificado contra los límites vigentes al momento de implementar.
6. Ningún token, email ni ticker de la cartera aparece en el repo, en la rama `estado` ni en los registros de Actions.
7. Con datos sin cambios sale exactamente un mensaje por día hábil (el testigo silencioso o, cuando toca, el mensual), y
   ninguno se repite por el segundo disparo del día.
8. El botón "Ver detalle" solo responde al chat configurado y con el `secret_token` correcto, y pasadas las 5 h no
   muestra el detalle (tests con la hora como parámetro: justo antes y justo después del vencimiento).

## 10. Riesgos

- Yahoo deja de responder o bloquea a GitHub. Mitigación: fuentes de respaldo (§4.1).
- La SEC bloquea los pedidos (falta de User-Agent o exceso de pedidos).
- Una categoría engañosa por un cargo único no detectado. Mitigación: alertas y pie del mensaje.
- Falsa confianza en el tablero. Mitigación: el pie de cada mensaje y esta spec.

## 11. Plan de iteración (propuesto)

1. Prueba de fuentes desde GitHub (§12, paso 1).
2. Núcleo puro: extracción de cifras, ficha, evaluación. Tests y mutaciones.
3. Adaptadores: SEC y la fuente de precios elegida. Comando local `report` y validación contra Coca-Cola e YPF.
4. El workflow diario de GitHub Actions (sección 5), con el estado y los avisos de Telegram. Primera corrida: verificar que Yahoo y la SEC responden desde GitHub.
5. Una semana en "sombra" (solo mirar los avisos) antes de darlo por bueno.

## 12. Pruebas en GitHub y plan de respaldo **[DECIDIDA 2026-12-17]**

Lo que no se puede verificar desde la máquina del usuario se prueba primero, con un respaldo definido de antemano.

| # | Qué se prueba | Cómo | Si falla (respaldo) |
|---|---|---|---|
| 1 | Que Yahoo, Alpha Vantage, Tesoro, FRED y la SEC respondan desde las máquinas de GitHub. **Resultado 2026-12-17** (rama `prueba-fuentes`): Yahoo (con User-Agent de navegador), Tesoro, Alpha Vantage y **SEC** (`companyfacts` de KO, ~350 KB comprimido) sí; FRED no | Workflow de prueba en una rama aparte, a mano: solo imprime código HTTP y tamaño por fuente (nada de cifras, email ni cartera). La SEC usa el secreto `SEC_USER_AGENT` | Precios: la siguiente fuente de §4.1. SEC: no tiene sustituto (el Worker no puede: 10 ms de CPU); si bloquea a GitHub, se corre `report` desde la máquina del usuario y se replantea §5 |
| 2 | Que el commit diario en la rama `estado` evite la desactivación a los 60 días | No se puede probar rápido (son 60 días). Se observa: GitHub manda un email de aviso antes de desactivar | **Respaldo con el Worker** (ya existe en el esqueleto): un cron de Cloudflare diario llama a la API de GitHub para reactivar el workflow (si estuviera desactivado) y dispararlo. Necesita un token de GitHub de permisos mínimos (solo Actions de este repo) guardado como secreto de Cloudflare. Se arma solo si el aviso llega o si el testigo mensual falla |
| 3 | Que el aviso salga en hora | Mirar la hora de llegada durante la semana en sombra (§11.5) | Si GitHub atrasa seguido más allá de las 9: el mismo cron del Worker (punto 2) dispara el workflow en hora, en lugar del cron de GitHub. **Activado el 2026-12-21** (v0.24): el Worker lanza `diario` a las 08:17 y 08:47 (`17,47 11 * * mon-fri`, en Cloudflare 1 = domingo) con la entrada `programada=true`, que corre como el cron (no como "Run workflow" a mano, que manda el resumen completo). El cron de GitHub queda como segundo respaldo: si llega tarde, ve el día ya procesado y no hace nada |
| 4 | Que una fuente caída no rompa el día | Tests con fuentes simuladas que fallan (§9.4) | — |

## Historial
- 2026-12-22 · v0.25 · §6.2: testigo diario silencioso cuando no hay novedades. Motivo: el 22/12 la corrida no se ejecutó y desde Telegram se veía igual que un día sin cambios. No cuenta para el mensual. Decisión de Bruno.
- 2026-12-21 · v0.24 · §12 punto 3 activado: el cron de GitHub no llegó en hora ninguno de los días hábiles (18/12: llegó 5 h tarde; 21/12: a las 10 todavía no). El Worker lanza el workflow `diario` a las 08:17 y 08:47 con `programada=true`; el cron de GitHub queda como segundo respaldo.
- 2026-12-18 · v0.23 · Equipo directivo en el informe: formulario 4 (compras y ventas en el mercado, 12 meses, planes 10b5-1 aparte), 8-K ítem 5.02 y trayectoria del CEO y CFO con Groq (con fuentes, sin noticias ni afirmaciones negativas).
- 2026-12-18 · v0.22 · §3.4.4 como el curso: reinversión con adquisiciones (0 + alerta si no se informan) y capital invertido que resta solo los valores negociables corrientes; los dos como parámetros. Decidido por Bruno antes de mirar los valores. Informe v3.
- 2026-12-18 · v0.21 · Informe: mediana en "¿Dónde fue el flujo libre?" y sección "Gestión del capital" (deuda neta, deuda neta / EBITDA, cobertura de intereses, pagos en acciones / ganancia, dilución), sin umbrales. Aviso cuando las adquisiciones no vienen en formato estándar. Informe v2. Quedan abiertas: adquisiciones en el crecimiento y definición de capital invertido.
- 2026-12-18 · v0.20 · §6.7 completa: página del informe armada en el Worker (sin JavaScript, CSP estricta, enlace fijado al commit), comando `/informe` que lanza el workflow con el ticker cifrado, aviso con el enlace al terminar. CPU en frío sin verificar en Cloudflare.
- 2026-12-18 · v0.19 · §6.7: workflow `informe` y `npm run informe` (pedido cifrado con relleno, toda la lista por pedido, ticker de fuera de la lista por el listado de la SEC); el diario reintenta la subida a `estado` con rebase.
- 2026-12-18 · v0.18 · §6.7: tablas de 10 ejercicios implementadas en el núcleo (resultados, ROIC, flujo libre, asignación) y DCF año por año; verificadas con Microsoft contra el curso.
- 2026-12-18 · v0.17 · El crecimiento implícito sale de los mensajes (redundante con el valor intrínseco; se sigue guardando en la ficha). Decisión de Bruno.
- 2026-12-18 · v0.16 · §3.4 integrada a la evaluación (campo `intrinsic`, no cambia la categoría), a las fichas (validadas con zod) y a los mensajes (dos líneas por acción completa; margen en la línea compacta; alertas del cálculo solo en el informe).
- 2026-12-18 · v0.15 · Núcleo de §3.4 implementado (`src/core/valuation/intrinsic.ts`, sin integrar todavía a la evaluación ni a los mensajes). Precisión: inventarios opcionales en el capital de trabajo (empresas sin inventario); signos de IFRS. Primera mirada con datos reales (parámetros sin tocar): Apple da crecimiento 0 % (casi no reinvierte: devuelve el flujo con recompras), Microsoft ~14,6 %, NVIDIA ~15,3 %.
- 2026-12-18 · v0.14 · §3.4 cerrada: capex de mantenimiento = amortizaciones (tope: capex total), impuestos fuera de rango → 21 %. §6.7 decidida: informe a pedido para cualquier ticker de la SEC. Decisión de Bruno.
- 2026-12-18 · v0.13 · §3.4: flujo libre con solo el capex de mantenimiento (como el curso de referencia; estimado = amortizaciones, a confirmar), crecimiento = mediana de 5 ejercicios de reinversión × ROIC, arrendamientos en el capital invertido. Verificado con Microsoft que ventas, EBIT e impuestos de la SEC coinciden con el curso. Propuesta §6.7: informe con tablas solo a pedido (plantilla fija servida por el Worker, workflow lanzado desde Telegram). Decisión de Bruno.
- 2026-12-18 · v0.12 · §3.4 decidida: valor intrínseco por DCF en dos etapas (10 años a g₁ + perpetuidad a 2,5 %), flujo libre de 12 meses menos pagos en acciones, g₁ por fundamentales (reinversión con capital de trabajo × ROIC) acotado a [0 %, 30 %], sensibilidad con g₁ − 3 puntos (editable); solo contexto hasta después de la semana en sombra. A confirmar: tasa de impuestos fuera de rango. §3.3: propuesta de indicios de texto con Groq, nunca como fuente de cifras. Decisión de Bruno.
- 2026-12-18 · Las fichas guardan de qué fuente salieron los balances, el precio y la tasa (§4.1 ya lo pedía y no se cumplía); el registro de Actions cuenta los precios por fuente, sin nombrar acciones. Los secretos se leen sin espacios ni saltos de línea en los bordes (un `TELEGRAM_TOKEN` mal pegado hizo fallar la primera corrida con HTTP 404). Decisión de Bruno.
- 2026-12-17 · release v1.0.0 · Implementado todo el plan (§11.1-11.4) salvo la semana en sombra (§11.5) y el pendiente §3.4. Decisión de Bruno.
- 2026-12-17 · v0.11 · Worker del botón implementado (webhook con secret_token y chat, vencimiento con la fecha de envío de Telegram, cron que lee `private.enc`). Verificado en la documentación: sin límite para editar botones propios. A confirmar: filtro opcional por usuario. Sin verificar: CPU del Worker con zod.
- 2026-12-17 · v0.10 · Workflow diario implementado (`.github/workflows/diario.yml`, `npm run daily`): archivos de la rama `estado`, guardar solo después de mandar, botones anotados 48 h. Pendiente §3.4 (valor intrínseco y margen de seguridad).
- 2026-12-17 · v0.9 · Se mantienen el mínimo de 60 meses y el tope de 20 % (decisión de Bruno). Adaptadores implementados (SEC, Yahoo, Tiingo, Tesoro, `^TNX`); Alpha Vantage no trae desdoblamientos: propuesta de sacarla (abierta). Yahoo dio 429 desde la máquina de desarrollo. Validación parcial de Coca-Cola (EV +0,25 %). YPF: USD en XBRL solo desde ~2020.
- 2026-12-17 · v0.8 · Decisiones de implementación del núcleo (§11.2): cifras presentadas estrictamente antes del día del precio; capitalización en base actual con lista de desdoblamientos y acciones por unidad por fecha; EV exige deuda y caja. Estado partido en público y privado cifrado (`STATE_KEY`), porque las fechas de mensajes delatarían la cartera. Mensual: primera corrida programada del mes, sin contar mensuales anteriores; un solo mensaje si coincide con novedades. Acción sin respuesta de las fuentes: conserva categoría y no avisa. Errores de configuración (incluida lista < 3). Abierta: mínimo de 60 meses frente al tope de 20 %. Decisión de Bruno.
- 2026-12-18 · v0.7 · Resultado de la prueba desde GitHub (§12): SEC, Yahoo, Tesoro y Alpha Vantage responden; FRED no, y se saca de las fuentes de la tasa (queda Tesoro → Yahoo `^TNX`). Decisión de Bruno.
- 2026-12-17 · v0.6 · Los botones "Ver detalle" desaparecen a las 5 h del envío: cron del Worker que los quita + control al tocar como respaldo. Decisión de Bruno.
- 2026-12-17 · v0.5 · Lista de 3 a 15 completas + 16 a 20 solo con categoría y botón "Ver detalle" (atendido por el Worker); más de 20, error. Aviso aparte y silencioso cuando una acción que no tenés sale de barata. Mensaje ordenado por urgencia (Revisar hoy / Para mirar / Sin cambios). Datos viejos: se mantiene medir desde el fin del período. §12 aprobada. Decisión de Bruno.
- 2026-12-17 · v0.4 · §4 decidida: varias fuentes por dato, en orden (precios: Yahoo → Alpha Vantage → Tiingo; tasa: Tesoro → FRED → Yahoo), probadas desde la máquina del usuario; Stooq descartado; nunca precios ajustados por dividendos. §9.1: la categoría de Coca-Cola deja de ser objetivo. Nueva §12: pruebas en GitHub y plan de respaldo (propuesta). Historial ordenado. Decisión de Bruno.
- 2026-12-17 · v0.3 · §3.1 decidida: historia mensual de 10 años con las cifras ya presentadas en cada fin de mes (fecha `filed`), en lugar de 10 cierres de ejercicio (percentiles gruesos y uso de cifras aún no publicadas). Meses con ganancia ≤ 0 fuera de la historia; sin datos si < 60 meses válidos o > 20 % excluidos. §3.3 fuera de la v1. Correcciones menores en §5. Decisión de Bruno.
- 2026-12-17 · v0.2 · horario de lunes a viernes de 8 a 9 de Argentina (dos disparos); avisos: solo novedades + mensaje mensual garantizado (reemplaza al resumen de los lunes); cartera privada (solo tickers, secreto `PORTFOLIO`); estado en la rama `estado`. Decisiones de Bruno.
- 2026-12-17 · v0.1 · sección 5 decidida: todo en GitHub Actions (decisión de Bruno), con ventajas, desventajas y mitigaciones. Abierto: dónde guardar el estado y el horario fino.
- 2026-12-17 · v0 · borrador inicial a partir del prototipo y de los análisis a mano de Coca-Cola e YPF.
