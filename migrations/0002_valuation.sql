-- Valuación de acciones (¿cara o barata?). Se aplica con: npx wrangler d1 migrations apply alertas-cripto --remote
-- Volumen: una fila por acción seguida en cada tabla (decenas como mucho). Escrituras: una vez por semana las fichas y
-- una fila cuando cambia la categoría de una acción.

CREATE TABLE valuation_snapshots (
  ticker      TEXT PRIMARY KEY,
  json        TEXT NOT NULL,          -- ValuationSnapshot (validada con zod al recibirla y al leerla)
  received_at INTEGER NOT NULL
);

CREATE TABLE valuation_verdicts (
  ticker     TEXT PRIMARY KEY,
  verdict    TEXT NOT NULL CHECK (verdict IN ('barata', 'normal', 'cara', 'sin_datos')),
  changed_at INTEGER NOT NULL
);
