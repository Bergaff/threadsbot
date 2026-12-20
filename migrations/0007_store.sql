-- Store v1. Sales remain disabled until explicitly configured.
CREATE TABLE IF NOT EXISTS store_invoices(
 order_id TEXT PRIMARY KEY REFERENCES commerce_orders(id), payment_id TEXT UNIQUE NOT NULL, terminal TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS store_one_checkout ON commerce_orders(owner_id,product,ifnull(author_id,'')) WHERE status IN ('created','pending');
CREATE TABLE IF NOT EXISTS store_exports(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, entitlement TEXT NOT NULL REFERENCES commerce_entitlements(id),
 author TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS store_export_owner ON store_exports(owner,entitlement);
CREATE TABLE IF NOT EXISTS store_usage(entitlement TEXT NOT NULL, author TEXT NOT NULL, PRIMARY KEY(entitlement,author));
CREATE TABLE IF NOT EXISTS store_subs(
 owner TEXT NOT NULL, author TEXT NOT NULL, entitlement TEXT NOT NULL REFERENCES commerce_entitlements(id),
 paused INTEGER DEFAULT 0, since INTEGER NOT NULL, lang TEXT NOT NULL, PRIMARY KEY(owner,author));
CREATE INDEX IF NOT EXISTS store_sub_author ON store_subs(author,paused);
CREATE TABLE IF NOT EXISTS store_feeds(author TEXT PRIMARY KEY, due INTEGER NOT NULL, lease TEXT, seen TEXT, gap INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS store_due ON store_feeds(due);
CREATE TABLE IF NOT EXISTS store_messages(
 id INTEGER PRIMARY KEY, owner TEXT NOT NULL, author TEXT NOT NULL, code TEXT NOT NULL, body TEXT NOT NULL,
 due INTEGER NOT NULL, attempts INTEGER DEFAULT 0, sent INTEGER, created INTEGER NOT NULL,
 UNIQUE(owner,author,code));
CREATE INDEX IF NOT EXISTS store_send ON store_messages(sent,due);
CREATE TABLE IF NOT EXISTS store_events(
 day TEXT NOT NULL, product TEXT NOT NULL, event TEXT NOT NULL, country TEXT NOT NULL, lang TEXT NOT NULL,
 network TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,product,event,country,lang,network));
CREATE TABLE IF NOT EXISTS store_switch(product TEXT PRIMARY KEY, stopped INTEGER NOT NULL);
CREATE VIEW IF NOT EXISTS store_active AS
 SELECT * FROM commerce_entitlements WHERE revoked_at IS NULL AND starts_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now');
CREATE VIEW IF NOT EXISTS store_following AS
 SELECT s.*, l.telegram_user_id AS uid, e.expires_at FROM store_subs s
 JOIN commerce_watch_links l ON l.owner_id=s.owner
 JOIN store_active e ON e.id=s.entitlement AND e.owner_id=s.owner
 WHERE s.paused=0 AND (e.product='premium' OR (e.product='watch' AND e.author_id=s.author));
