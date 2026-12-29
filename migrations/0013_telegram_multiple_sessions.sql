-- Preserve existing links while allowing the same Telegram account on several site owners.
DROP VIEW IF EXISTS store_following;
CREATE TABLE commerce_watch_links_new (
  owner_id TEXT PRIMARY KEY NOT NULL REFERENCES commerce_owners(id),
  telegram_user_id INTEGER NOT NULL,
  created_ms INTEGER NOT NULL
);
INSERT INTO commerce_watch_links_new SELECT owner_id,telegram_user_id,created_ms FROM commerce_watch_links;
DROP TABLE commerce_watch_links;
ALTER TABLE commerce_watch_links_new RENAME TO commerce_watch_links;
CREATE INDEX commerce_watch_links_telegram ON commerce_watch_links(telegram_user_id);
CREATE VIEW store_following AS
 SELECT s.*, l.telegram_user_id AS uid, e.expires_at FROM store_subs s
 JOIN commerce_watch_links l ON l.owner_id=s.owner
 JOIN store_active e ON e.id=s.entitlement AND e.owner_id=s.owner
 WHERE s.paused=0 AND (e.product='premium' OR (e.product='watch' AND e.author_id=s.author));
