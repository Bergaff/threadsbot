-- Не включает привязку в работающем боте или продажи. Храним только хеш токена и проверочного кода.
CREATE TABLE IF NOT EXISTS commerce_watch_link_intents (
  token_hash TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  author TEXT NOT NULL,
  stable_author_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('waiting','claimed','consumed','locked')),
  telegram_user_id INTEGER,
  code_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  CHECK (expires_ms > created_ms),
  CHECK ((state='waiting' AND telegram_user_id IS NULL AND code_hash IS NULL) OR
         (state IN ('claimed','consumed','locked') AND telegram_user_id IS NOT NULL AND code_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS commerce_watch_link_expiry ON commerce_watch_link_intents(expires_ms);
