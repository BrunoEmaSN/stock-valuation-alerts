# Spec: valuación de acciones ("¿está cara o barata?")

> **Estado: borrador v0.2 (2026-12-17).** Documento para iterar. Lo marcado **[ABIERTA]** está por decidir y lo marcado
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

## 5. Dónde corre cada cosa **[DECIDIDA 2026-12-17: todo en GitHub Actions]**

### Diseño
Un único workflow diario de GitHub Actions hace todo: baja los balances de la SEC y los precios, arma las fichas,
evalúa, manda el Telegram y guarda el estado (la última categoría de cada acción y la fecha del último resumen semanal).
No interviene el Worker. El Worker y D1 quedan en el esqueleto por si más adelante hacen falta comandos o tiempo real.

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
| El cron se atrasa o, con carga alta, GitHub descarta la ejecución | Minuto raro (:37). Un día perdido se compensa al siguiente (se compara contra la última categoría guardada). |
| **Repo público: los crons se desactivan tras 60 días sin actividad** (falla en silencio). Que el cron corra NO cuenta como actividad. | Cada corrida hace un commit del estado (al menos guarda el día procesado), que probablemente cuenta como actividad (**sin verificar**). Además, el mensaje mensual garantizado (sección 6) funciona como testigo: si pasa un mes sin ningún mensaje, algo se cortó. |
| Registros públicos | Registros mínimos ("OK, N acciones"), sin cifras ni categorías. La lista ya es pública. |
| Sin comandos instantáneos por Telegram | Botón "Run workflow". |
| Yahoo o la SEC podrían bloquear las máquinas de GitHub | **Sin verificar**: probarlo en la primera corrida. La SEC respondió desde la máquina del usuario. |
| Dependencia de GitHub | Aceptable para un tablero no crítico. |

### Estado entre corridas **[DECIDIDA: JSON en una rama `estado`]**
Contenido: último día procesado, última categoría de cada acción de la lista y fecha del último mensaje enviado.
**Nunca incluye la cartera.**
| Opción | A favor | En contra |
|---|---|---|
| **JSON en una rama aparte `estado`**, con commit del workflow (`GITHUB_TOKEN` con `contents: write`) | Simple, sin credenciales extra. Historial de categorías auditable. Probable actividad contra la desactivación. | Público; un commit por día (fuera de `main`) |
| Artefacto de Actions | Sin commits | Máximo 90 días; leerlo desde la corrida siguiente es engorroso |
| Caché de Actions | Sin commits | Se borra a los 7 días sin uso; no sirve para estado |
| D1 por la API de Cloudflare | Privado | Token de Cloudflare con escritura en GitHub |

Si el estado se pierde, la consecuencia es benigna: llega un resumen completo de más.

### Secretos (en GitHub)
`TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `SEC_USER_AGENT` ("Nombre email", lo exige la SEC) y `PORTFOLIO` (tickers de
la cartera separados por coma, p. ej. `KO,YPF`).

## 6. Avisos (Telegram) **[DECIDIDA 2026-12-17: solo novedades + mensaje mensual garantizado]**

Reemplaza la decisión anterior (cambios + resumen de los lunes).

1. **Novedades** (mensaje ese mismo día, con todas las del día juntas):
   - una acción de la lista **entra en "barata"**;
   - una acción **de tu cartera cambia de categoría**, cualquiera que sea el cambio (por ejemplo, pasa a "cara");
   - una acción de tu cartera **pasa a "sin datos"** (pérdidas, datos viejos o un desdoblamiento sin resolver).
   El resto de los cambios (una acción que no tenés y que sale de "barata" o pasa a "cara") se guarda sin avisar.
   **[ABIERTA menor]** ¿Avisar también cuando una acción que no tenés sale de "barata"?
2. **Mensaje mensual garantizado:** el primer día hábil de cada mes, si en los **30 días anteriores no salió ningún
   mensaje**, llega uno con este formato:
   - "Nada nuevo: ninguna acción de tu lista está barata" (o las que lo están);
   - el estado de cada empresa de tu cartera;
   - la acción más cerca de entrar en "barata".
   Sirve de resumen y de testigo de que el sistema sigue vivo. Así nunca pasan más de ~30 días sin un mensaje.
3. **Errores:** si una corrida no puede evaluar (la SEC o Yahoo caídos), no manda novedades falsas. Si falla 3 días
   hábiles seguidos, manda un único aviso de problema.
4. **Formato:** las empresas de tu cartera van primero y marcadas (💼). Cada acción muestra categoría, precio, múltiplo
   principal frente a la mediana histórica y el percentil, crecimiento implícito y alertas de calidad de datos.
   Pie fijo: "Tablero, no señal de compra". Se dice "barata frente a su historia", no "para invertir": que una acción
   esté barata no la convierte en buena compra (ver los casos de YPF y de las cíclicas).
5. **Corrida a mano:** botón "Run workflow" de GitHub (también desde la app). Siempre manda el resumen completo.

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
6. Ningún token, email ni ticker de la cartera aparece en el repo, en la rama `estado` ni en los registros de Actions.
7. Con datos sin cambios, durante 30 días seguidos sale exactamente un mensaje (el mensual), y ninguno se repite por el
   segundo disparo del día.

## 10. Riesgos

- Yahoo deja de responder o bloquea a Cloudflare o a GitHub.
- La SEC bloquea los pedidos (falta de User-Agent o exceso de pedidos).
- Una categoría engañosa por un cargo único no detectado. Mitigación: alertas y pie del mensaje.
- Falsa confianza en el tablero. Mitigación: el pie de cada mensaje y esta spec.

## 11. Plan de iteración (propuesto)

1. Cerrar las decisiones de las secciones 3.1 (regla) y 4 (fuente de precios).
2. Núcleo puro: extracción de cifras, ficha, evaluación. Tests y mutaciones.
3. Adaptadores: SEC y la fuente de precios elegida. Comando local `report` y validación contra Coca-Cola e YPF.
4. El workflow diario de GitHub Actions (sección 5), con el estado y los avisos de Telegram. Primera corrida: verificar que Yahoo y la SEC responden desde GitHub.
5. Una semana en "sombra" (solo mirar los avisos) antes de darlo por bueno.

## Historial
- 2026-12-17 · v0 · borrador inicial a partir del prototipo y de los análisis a mano de Coca-Cola e YPF.
- 2026-12-17 · v0.2 · horario de lunes a viernes de 8 a 9 de Argentina (dos disparos); avisos: solo novedades + mensaje mensual garantizado (reemplaza al resumen de los lunes); cartera privada (solo tickers, secreto `PORTFOLIO`); estado en la rama `estado`. Decisiones de Bruno.
- 2026-12-17 · v0.1 · sección 5 decidida: todo en GitHub Actions (decisión de Bruno), con ventajas, desventajas y mitigaciones. Abierto: dónde guardar el estado y el horario fino.
