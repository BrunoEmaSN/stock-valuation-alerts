-- Estado del bot de tendencia diaria. Se aplica con: npx wrangler d1 migrations apply alertas-cripto --remote
-- Volumen esperado: unas pocas filas por mes (una por señal). No hace falta ningún índice.

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE signals (
  id              TEXT PRIMARY KEY,                       -- "<símbolo>:<apertura de la vela diaria en ms>"
  symbol          TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('long', 'short')),
  candle_t        INTEGER NOT NULL,
  entry           REAL NOT NULL,
  stop            REAL NOT NULL,
  r               REAL NOT NULL,                          -- 1R en precio
  rules_version   TEXT NOT NULL,                          -- con qué parámetros se generó (rulesVersion)
  created_at      INTEGER NOT NULL,
  notified_at     INTEGER,                                -- NULL = el aviso todavía no salió
  decision        TEXT CHECK (decision IN ('long', 'short', 'none')),
  decided_at      INTEGER,
  closed_at       INTEGER,                                -- posición cerrada por el usuario
  exit_notified_t INTEGER                                 -- vela diaria del último aviso de salida enviado
);
