/**
 * Parámetros del núcleo. Cada número que se agregue acá es una HIPÓTESIS (convención o valor a validar), nunca un número
 * mágico dentro de la lógica. Cada resultado guarda la versión de los parámetros con los que se calculó.
 */

/** Huella determinística (FNV-1a 32 bits) de un objeto de configuración, con prefijo de versión (p. ej. `v1-1a2b3c4d`). */
export function configVersion(prefix: string, cfg: unknown): string {
  const s = JSON.stringify(cfg);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${prefix}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** Parámetros de la valuación (spec §3.1 y §8). Hipótesis fijadas antes de mirar resultados. */
export interface ValuationConfig {
  /** largo de la historia: fines de mes hacia atrás (10 años) */
  historyMonths: number;
  /** percentil (fracción) igual o por debajo del cual la acción está "barata" */
  cheapPercentile: number;
  /** percentil (fracción) igual o por encima del cual la acción está "cara" */
  expensivePercentile: number;
  /** banda de histéresis (fracción): para salir de "barata"/"cara" hay que cruzar el umbral más esta banda */
  hysteresis: number;
  /** meses válidos mínimos para opinar */
  minValidMonths: number;
  /** fracción máxima de meses de la ventana que pueden quedar fuera */
  maxExcludedFraction: number;
  /** días máximos entre una fecha y el último cierre disponible (fines de semana y feriados) */
  maxPriceGapDays: number;
  periods: {
    /** duración (días) de un período anual */
    annualMinDays: number;
    annualMaxDays: number;
    /** duración (días) de un acumulado del año (6 o 9 meses; también 3) */
    ytdMinDays: number;
    ytdMaxDays: number;
    /** tolerancia (días) al emparejar fechas de períodos */
    matchToleranceDays: number;
    /** ventana (días) para buscar las acciones en circulación de ~1 año antes */
    yearBeforeAfterDays: number;
    yearBeforeBeforeDays: number;
  };
  flags: {
    /** tasa de impuesto aceptable [min, max]; afuera = posibles cargos o beneficios únicos */
    taxRateMin: number;
    taxRateMax: number;
    /** cambio relativo del flujo operativo anual que dispara la alerta */
    ocfJump: number;
    /** cambio relativo de las acciones en un año que dispara la alerta */
    sharesJump: number;
    /** días desde el fin del último período informado para considerar los datos viejos */
    staleDaysTtm: number;
    staleDaysAnnual: number;
  };
  /** valor intrínseco y margen de seguridad (spec §3.4): solo contexto, no decide la categoría */
  intrinsic: IntrinsicConfig;
}

/** Parámetros del flujo de caja descontado en dos etapas (spec §3.4). Hipótesis editables. */
export interface IntrinsicConfig {
  /** años de la primera etapa (crecimiento g₁) */
  projectionYears: number;
  /** crecimiento perpetuo desde el año siguiente a la primera etapa */
  terminalGrowth: number;
  /** límites de g₁ */
  growthFloor: number;
  growthCap: number;
  /** ejercicios anuales (los últimos presentados) de los que se toma la mediana de reinversión × ROIC */
  growthYears: number;
  /** mínimo de ejercicios válidos entre esos para estimar g₁ */
  minGrowthYears: number;
  /** puntos que se le restan a g₁ para la línea de sensibilidad (con piso en `growthFloor`) */
  sensitivityDelta: number;
  /** tasa de impuestos que se usa si la efectiva sale de [flags.taxRateMin, flags.taxRateMax] (federal de EE.UU.) */
  fallbackTaxRate: number;
  /** la reinversión suma las adquisiciones (crecimiento inorgánico), como el curso de referencia (spec §3.4.4) */
  reinvestmentIncludesAcquisitions: boolean;
  /**
   * qué resta el capital invertido: 'cash' = caja e inversiones; 'marketable_securities' = solo los valores negociables
   * corrientes, como el curso (la caja cuenta como capital del negocio) (spec §3.4.4)
   */
  investedCapitalDeducts: 'cash' | 'marketable_securities';
}

export const VALUATION_CONFIG: ValuationConfig = {
  historyMonths: 120,
  cheapPercentile: 0.25,
  expensivePercentile: 0.75,
  hysteresis: 0.05,
  minValidMonths: 60,
  maxExcludedFraction: 0.2,
  maxPriceGapDays: 7,
  periods: {
    annualMinDays: 340,
    annualMaxDays: 380,
    ytdMinDays: 80,
    ytdMaxDays: 300,
    matchToleranceDays: 15,
    yearBeforeAfterDays: 45,
    yearBeforeBeforeDays: 120,
  },
  flags: {
    taxRateMin: 0,
    taxRateMax: 0.45,
    ocfJump: 0.5,
    sharesJump: 0.05,
    staleDaysTtm: 140,
    staleDaysAnnual: 480,
  },
  intrinsic: {
    projectionYears: 10,
    terminalGrowth: 0.025,
    growthFloor: 0,
    growthCap: 0.3,
    growthYears: 5,
    minGrowthYears: 3,
    sensitivityDelta: 0.03,
    fallbackTaxRate: 0.21,
    reinvestmentIncludesAcquisitions: true,
    investedCapitalDeducts: 'marketable_securities',
  },
};

export const VALUATION_CONFIG_PREFIX = 'val1';
export const VALUATION_CONFIG_VERSION = configVersion(VALUATION_CONFIG_PREFIX, VALUATION_CONFIG);

/** Parámetros de la lista y de los avisos (spec §2, §5 y §6). No cambian ningún cálculo de valuación. */
export interface AlertsConfig {
  /** tamaño de la lista: mínimo, acciones "completas" y máximo total (spec §2) */
  minWatch: number;
  maxFull: number;
  maxWatch: number;
  /** días sin ningún mensaje para que salga el mensaje mensual garantizado */
  monthlySilenceDays: number;
  /** días hábiles seguidos sin poder evaluar para mandar el aviso de problema */
  failureAlertDays: number;
  /** huso horario de Argentina, en minutos respecto de UTC (no cambia de hora) */
  utcOffsetMinutes: number;
  /** hora local (minutos desde las 00:00) a partir de la cual el aviso se marca como atrasado */
  lateAfterLocalMinutes: number;
  /** largo máximo de un mensaje de Telegram (límite 4096): más largo se parte en varios */
  maxMessageChars: number;
  /** botones "Ver detalle" por fila */
  buttonsPerRow: number;
  /** horas tras las que se quitan los botones "Ver detalle" (spec §6.6) */
  buttonTtlHours: number;
  /** horas que un mensaje con botones queda anotado en el estado privado (después ya no hay nada que quitar) */
  buttonStateKeepHours: number;
}

export const ALERTS_CONFIG: AlertsConfig = {
  minWatch: 3,
  maxFull: 15,
  maxWatch: 20,
  monthlySilenceDays: 30,
  failureAlertDays: 3,
  utcOffsetMinutes: -180,
  lateAfterLocalMinutes: 9 * 60,
  maxMessageChars: 4096,
  buttonsPerRow: 2,
  buttonTtlHours: 5,
  buttonStateKeepHours: 48,
};

/** Parámetros del informe con tablas (spec §6.7). No cambian el valor intrínseco ni la categoría. */
export interface ReportConfig {
  /** ejercicios anuales que muestran las tablas */
  years: number;
  /** para un ticker que no está en la lista: múltiplo principal y prima de riesgo (spec §6.7) */
  defaultPrimary: 'pe' | 'ev_ebitda';
  defaultRiskPremium: number;
  /** equipo directivo (spec §6.7): período de los formularios 4 y de los 8-K, en días */
  insiderWindowDays: number;
  /** más formularios 4 que estos en el período: error explícito en la sección (no se recorta) */
  insiderMaxFilings: number;
  /** ítems del 8-K que son cambios en la dirección (5.02: altas, bajas y remuneración de directivos) */
  leadershipItems: string[];
  /** se reutiliza la trayectoria escrita por IA del informe anterior si tiene menos de estos días */
  profileMaxAgeDays: number;
}

export const REPORT_CONFIG: ReportConfig = {
  years: 10,
  defaultPrimary: 'pe',
  defaultRiskPremium: 0.03,
  insiderWindowDays: 365,
  insiderMaxFilings: 500,
  leadershipItems: ['5.02'],
  profileMaxAgeDays: 90,
};
