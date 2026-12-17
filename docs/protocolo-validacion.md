# Protocolo de validación de la tendencia diaria

> Escrito ANTES de correr la validación con más símbolos y funding (2026-12-17). Las reglas de decisión de abajo no se
> modifican después de ver resultados. Si no se cumplen, la conclusión es "no validado" y NO se cambian parámetros ni
> criterios para que se cumplan. Cualquier cambio posterior va en una sección "Enmiendas" con fecha y motivo.

## Hipótesis primaria (H1)

La estrategia que está en producción (`DEFAULT_CONFIG.trend`: ruptura Donchian de 55 días, salida a 20 días, stop 2 ATR,
long y short) tiene esperanza **neta positiva por operación**, después de comisiones, slippage **y funding**, sobre un
universo amplio y liviano de sesgo de supervivencia.

Es la única hipótesis que decide. Todo lo demás es diagnóstico (ver abajo).

## Datos

- Bybit, perpetuos lineales USDT, velas diarias, estado `Trading` **y `Closed`** (contratos dados de baja).
- Período de estudio: 2021-01-01 → corte de los datos congelados. Las operaciones se consideran desde 2021-04-01
  (80 velas de calentamiento).
- Funding: historial real de Bybit de cada contrato (eventos de 1, 4 u 8 horas según el contrato).

## Universo

- **Todos** los perpetuos USDT con al menos 200 días de vida dentro del período. No se elige a mano ni por rendimiento.
- Compuerta de liquidez **causal**, evaluada en el cierre de la vela de la señal: promedio de 30 días de
  (volumen en base × cierre) ≥ **20 000 000 USDT**. Usa solo velas ya cerradas.
- Los contratos dados de baja se mantienen. Una posición abierta al momento de la baja se cierra en la última vela
  disponible.

## Muestras

- **Vista**: BTC, ETH, SOL, XRP, DOGE, BNB. Su comportamiento 2022-2026 ya se había analizado; no es evidencia nueva.
- **Fresca**: todos los demás. **Los criterios de decisión se aplican a la muestra fresca.**
- Para las seis vistas, 2021 es fresco en el tiempo y se informa aparte.

## Costos

- Comisión 5,5 bps + slippage 2 bps por lado (los de siempre).
- Funding por evento en `(entrada, salida]`: `costo_R = lado × tasa × precio / R`, con `lado = +1` en long y `−1` en
  short (el long paga cuando la tasa es positiva). `precio` = cierre de la vela diaria que contiene el evento.
  Entrada = cierre de la vela de la señal; salida = cierre de la vela de salida.
- Una operación sin cobertura de funding (huecos en el historial) se **cuenta y se informa**; el criterio se calcula
  sin ellas y también suponiéndoles funding 0, y debe cumplirse en ambos casos.

## Criterios de decisión (deben cumplirse TODOS, sobre la muestra fresca)

- **S1.** La media de R neto con funding es > 0 **y** el límite inferior del IC 95 % es > 0. El IC es un bootstrap **por
  clústeres** (se remuestrean símbolos y, dentro de cada uno, operaciones), porque los símbolos cripto se mueven juntos.
- **S2.** Entre los símbolos con ≥ 5 operaciones, al menos el 50 % tiene R neto total > 0.
- **S3.** En al menos 3 de los 5 años calendario 2021-2025 (por fecha de entrada), la media de R neto es > 0.

Resultado: los tres se cumplen ⇒ **"consistente con ventaja, pasa a modo sombra"**. Cualquier otro caso ⇒ **"no validado"**.
Pasar el criterio no prueba que haya ventaja: solo que esta prueba no la refuta.

## Diagnósticos (no deciden, se informan siempre)

- Vivos vs. dados de baja (cuánto pesa el sesgo de supervivencia).
- Visto vs. fresco; 2021 vs. 2022-2026.
- Entradas al azar con el mismo stop y la misma salida (¿importa la regla de entrada?).
- Sensibilidad a costos (15 y 30 bps por lado) y al umbral de liquidez (5 M y 50 M).
- Concentración: resultado sin el 1 % de mejores operaciones; mediana por operación.
- Variantes exploratorias (20/10, solo long): **no** se usan para decidir.

## Limitaciones declaradas de antemano

- Un solo proveedor de datos (Bybit); la liquidez se mide con su volumen, no con el del mercado total.
- Los contratos migrados (p. ej. MATIC → POL) se tratan como símbolos distintos.
- El funding usa el cierre diario como precio de referencia (aproximación).
- Ejecución supuesta al cierre diario, sin deslizamiento adicional por tamaño de orden.
- Aun con contratos dados de baja, el universo solo contiene lo que Bybit llegó a listar.

## Resultado (corrida del 2026-12-17, datos hasta 2026-12-17)

Los criterios de arriba NO se modificaron después de ver resultados. Reproducible con `npm run validate -- run` sobre los datos congelados.

**Veredicto: NO VALIDADO.** Los tres criterios fallan, con el funding faltante excluido o supuesto en 0 (no faltó cobertura en ninguna operación).

- Universo: 782 perpetuos elegibles (263 dados de baja); 325 operaron con la compuerta de 20 M USDT (6 vistos, 319 frescos).
  1 592 operaciones, 1 436 en la muestra fresca; 9 cerradas por baja del contrato.
- **S1** (muestra fresca, n = 1 436): media −0,022 R por operación; IC 95 % por símbolo [−0,192, +0,173]. No es positiva ni distinguible de cero.
- **S2**: 30 de 78 símbolos con ≥ 5 operaciones tienen R total > 0 (38 %).
- **S3**: años con media > 0: 2023 (+0,66). 2021 −0,58 · 2022 −0,13 · 2024 −0,39 · 2025 −0,01.

Diagnósticos (no deciden):

- Los 6 símbolos "vistos" dan +0,42 R por operación (+0,50 desde 2022), consistente con la investigación previa; la muestra fresca no lo reproduce. La
  ventaja aparente venía de BTC, ETH, SOL, XRP, DOGE y BNB (los grandes, elegidos con información de hoy).
- Vivos −0,01 R vs. dados de baja −0,07 R: el sesgo de supervivencia explica poco de la diferencia.
- Entradas al azar con la misma salida: −0,25 R (la regla, sin funding, −0,05 R): la regla de entrada aporta algo (+0,2 R), pero no alcanza para ganar.
- Costos: a 30 bps por lado la media pasa a −0,05 R. Liquidez: a 5 M +0,02 R, a 50 M −0,08 R (más líquido, peor). Ningún IC excluye el cero.
- Funding: no es el problema. La media por operación (−0,013 R, a favor) la mueven unos pocos largos en altcoins con *short squeezes* (hasta −27 R);
  sin el 1 % de cada cola cuesta +0,03 R. Signo verificado con BTC (tasa media positiva: el long paga).
- Concentración: mediana de la operación −0,99 R, 27 % de aciertos; sin el 1 % mejor, la media es −0,24 R.
- Exploratorio, **sin valor de decisión** (se miró después de ver el resultado; hay que confirmarlo con datos nuevos antes de creerlo):
  largos −0,11 R (16 % de aciertos) vs. cortos +0,11 R (44 %); Donchian 20/10 ≈ 0,00 R.

Lectura: no hay evidencia de que esta estrategia gane dinero en un universo amplio. Lo observado antes en los 6 símbolos grandes
no se generaliza. No pasa a modo sombra. No se cambian parámetros para "arreglarlo".
