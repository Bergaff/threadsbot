-- Только постоянная привязка владельца к Telegram; отдельно не создаёт подписку на автора.
CREATE TABLE IF NOT EXISTS commerce_watch_links (
  owner_id TEXT PRIMARY KEY NOT NULL REFERENCES commerce_owners(id),
  telegram_user_id INTEGER NOT NULL UNIQUE,
  created_ms INTEGER NOT NULL
);
