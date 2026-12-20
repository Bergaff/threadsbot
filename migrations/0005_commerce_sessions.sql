-- Изолированная модель владения: строки не влияют на действующую авторизацию.
CREATE TABLE IF NOT EXISTS commerce_owners (
  id TEXT PRIMARY KEY NOT NULL,
  created_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS commerce_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK (length(token_hash)=64),
  owner_id TEXT NOT NULL REFERENCES commerce_owners(id),
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL CHECK (expires_ms>created_ms),
  revoked_ms INTEGER
);
CREATE INDEX IF NOT EXISTS commerce_sessions_owner ON commerce_sessions(owner_id,revoked_ms);
CREATE INDEX IF NOT EXISTS commerce_sessions_expiry ON commerce_sessions(expires_ms);
CREATE TABLE IF NOT EXISTS commerce_recovery_codes (
  code_hash TEXT PRIMARY KEY NOT NULL CHECK (length(code_hash)=64),
  owner_id TEXT NOT NULL REFERENCES commerce_owners(id),
  created_ms INTEGER NOT NULL,
  used_ms INTEGER,
  used_by_session_hash TEXT UNIQUE REFERENCES commerce_sessions(token_hash),
  CHECK ((used_ms IS NULL AND used_by_session_hash IS NULL) OR (used_ms IS NOT NULL AND used_by_session_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS commerce_recovery_owner ON commerce_recovery_codes(owner_id,used_ms);
