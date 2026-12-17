/**
 * Parámetros de las reglas. Cada número es una HIPÓTESIS a validar con backtest,
 * no una verdad. Todo cambio de valores cambia `rulesVersion`, que se guarda con cada señal.
 */
export interface RulesConfig {
  direction: {
    /** EMA sobre cierres diarios */
    emaPeriod: number;
    /** velas sobre las que se mide la pendiente de la EMA */
    slopeLookback: number;
    atrPeriod: number;
    /** |cierre − EMA| menor a esto (en ATR) = precio pegado a la EMA = lateral */
    minDistanceAtr: number;
    /** pendiente mínima de la EMA, en ATR por vela */
    minSlopeAtr: number;
    minCandles: number;
  };
  zone: {
    /** velas a cada lado para confirmar un pivote */
    pivotSide: number;
    /** cuántas velas hacia atrás se miran pivotes y swings */
    pivotLookback: number;
    emaPeriods: number[];
    fibRatios: number[];
    /** un swing se confirma cuando el precio revierte este múltiplo de ATR */
    swingAtrMult: number;
    atrPeriod: number;
    /** ancho máximo de un cluster de niveles, en ATR */
    clusterAtr: number;
    /** tipos de herramienta DISTINTOS que deben coincidir (pivot / fib / ema) */
    minTools: number;
    /** tolerancia alrededor de la zona para considerar que el precio está en ella, en ATR */
    proximityAtr: number;
    minCandles: number;
  };
  trigger: {
    /** mecha del lado de rechazo / rango total de la vela */
    wickRatio: number;
    /** si la vela perfora la zona más que esto (ATR), la zona falló: no es rechazo */
    maxPenetrationAtr: number;
    structurePivotSide: number;
    /** ventana (velas 15m) donde se busca el toque a la zona + el quiebre de estructura */
    structureWindow: number;
    breakout: {
      enabled: boolean;
      /** no operar la primera ruptura de un nivel (suele ser trampa): esperar retesteo */
      skipFirstBreak: boolean;
    };
  };
  /** Seguimiento de tendencia diario (ruptura de canal de Donchian). Parámetros por CONVENCIÓN (sistema 2 de las "tortugas"), no ajustados. */
  trend: {
    atrPeriod: number;
    /** entrada: el cierre supera el máximo (o rompe el mínimo) de las N velas diarias anteriores */
    entryPeriod: number;
    /** salida: el cierre rompe el mínimo (o supera el máximo) de las N velas diarias anteriores */
    exitPeriod: number;
    /** stop inicial = stopAtr × ATR diario (esa distancia es 1R) */
    stopAtr: number;
    /** no operar en corto */
    longOnly: boolean;
    /** velas diarias mínimas para evaluar */
    minCandles: number;
  };
  filters: {
    /** operar solo dentro de la ventana horaria (hora UTC; se evalúa con la hora de CIERRE de la vela que decide) */
    sessionEnabled: boolean;
    /** inicio de la ventana, hora UTC (12 = 09:00 Argentina) */
    sessionStartUtcHour: number;
    /** fin de la ventana, hora UTC, exclusivo (2 = 23:00 Argentina; si es menor que el inicio, cruza la medianoche) */
    sessionEndUtcHour: number;
    /** descartar si el precio ya está más allá del borde de invalidación de la zona */
    rejectBrokenZone: boolean;
    /** R mínimo en múltiplos de ATR de la zona (0 = desactivado) */
    minRAtr: number;
    /** R mínimo como múltiplo del costo ida y vuelta: exige R >= mult × costo (0 = desactivado). 10 = el costo es <= 0.1R */
    minRCostMult: number;
    /** costo por lado que se supone para el filtro anterior (comisión + deslizamiento), en puntos básicos */
    costBpsPerSide: number;
  };
  risk: {
    /** el stop va más allá del borde de la zona por este múltiplo del ATR de la zona */
    stopBufferAtr: number;
  };
  exits: {
    /** fracción de la posición que sale en el objetivo 1 (swing previo) */
    tp1Fraction: number;
    /** fracción que sale en el objetivo 2 (extensión fib); el resto (runner) sale por trailing */
    tp2Fraction: number;
    /** razón de la extensión fib de la pata de impulso para el objetivo 2 (1.272 o 1.618) */
    tp2ExtensionRatio: number;
    /** EMA de la temporalidad chica que hace de trailing del runner */
    trailEmaPeriod: number;
    /** salida por tiempo: máximo de velas de la temporalidad chica con la posición abierta */
    maxHoldBars: number;
    /** al cumplirse el objetivo 1, el stop pasa a la entrada */
    breakevenAfterTp1: boolean;
  };
}

export const DEFAULT_CONFIG: RulesConfig = {
  direction: {
    emaPeriod: 50,
    slopeLookback: 5,
    atrPeriod: 14,
    minDistanceAtr: 0.25,
    minSlopeAtr: 0.05,
    minCandles: 150,
  },
  zone: {
    pivotSide: 3,
    pivotLookback: 300,
    emaPeriods: [50, 200],
    fibRatios: [0.5, 0.618, 0.786],
    swingAtrMult: 3,
    atrPeriod: 14,
    clusterAtr: 0.5,
    minTools: 2,
    proximityAtr: 0.5,
    minCandles: 250,
  },
  trigger: {
    wickRatio: 0.6,
    maxPenetrationAtr: 1,
    structurePivotSide: 2,
    structureWindow: 12,
    breakout: { enabled: true, skipFirstBreak: true },
  },
  trend: {
    atrPeriod: 14,
    entryPeriod: 55,
    exitPeriod: 20,
    stopAtr: 2,
    longOnly: false,
    minCandles: 80,
  },
  filters: {
    sessionEnabled: true,
    sessionStartUtcHour: 12,
    sessionEndUtcHour: 2,
    rejectBrokenZone: true,
    minRAtr: 0,
    minRCostMult: 0,
    costBpsPerSide: 7.5,
  },
  risk: {
    stopBufferAtr: 0.25,
  },
  exits: {
    tp1Fraction: 0.5,
    tp2Fraction: 0.25,
    tp2ExtensionRatio: 1.272,
    trailEmaPeriod: 20,
    maxHoldBars: 96,
    breakevenAfterTp1: true,
  },
};

/**
 * Valuación de acciones (¿cara o barata frente a su propia historia?). Separada de `RulesConfig` para que cambiarla no
 * cambie la versión de las señales de tendencia. Son CONVENCIONES fijadas antes de mirar resultados, no valores ajustados:
 * la valuación predice algo a 10 años y casi nada a uno, así que esto es un tablero, no una señal de compra.
 */
export interface ValuationConfig {
  /** percentil del múltiplo actual dentro de su historia a partir del cual es "barata" (<=) */
  cheapPercentile: number;
  /** percentil a partir del cual es "cara" (>=) */
  expensivePercentile: number;
  /** banda para salir de una categoría (evita avisos de ida y vuelta cuando el precio ronda el umbral) */
  hysteresis: number;
  /** cierres de ejercicio con múltiplo válido mínimos para opinar */
  minHistory: number;
  /** ejercicios hacia atrás que entran en la historia */
  historyYears: number;
  /** días desde el cierre del último período informado para avisar que los datos están viejos (últimos 12 meses / solo anual) */
  staleDaysTtm: number;
  staleDaysAnnual: number;
  /** tasa de impuesto que se considera "normal"; fuera de [min, max] se avisa que la ganancia neta puede estar distorsionada */
  taxRateMin: number;
  taxRateMax: number;
  /** variación interanual del flujo operativo (fracción) a partir de la cual se avisa de posibles cobros/pagos únicos */
  ocfJump: number;
  /** variación de la cantidad de acciones (fracción) a partir de la cual se avisa de un posible desdoblamiento o emisión */
  sharesJump: number;
}

export const DEFAULT_VALUATION: ValuationConfig = {
  cheapPercentile: 0.25,
  expensivePercentile: 0.75,
  hysteresis: 0.05,
  minHistory: 5,
  historyYears: 10,
  staleDaysTtm: 140,
  staleDaysAnnual: 480,
  taxRateMin: 0,
  taxRateMax: 0.45,
  ocfJump: 0.5,
  sharesJump: 0.05,
};

/** Huella determinística (FNV-1a 32 bits) de un objeto de configuración. */
function fingerprint(obj: unknown): string {
  const s = JSON.stringify(obj);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Huella determinística (FNV-1a 32 bits) de la configuración. */
export function rulesVersion(cfg: RulesConfig): string {
  return `r1-${fingerprint(cfg)}`;
}

/** Versión de los parámetros de valuación (se guarda con cada evaluación). */
export function valuationVersion(cfg: ValuationConfig): string {
  return `v1-${fingerprint(cfg)}`;
}
