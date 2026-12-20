-- Добавочная основа; применение миграции не включает продажи и не меняет старые таблицы.
-- Идентификаторы владельца и заказа должны быть случайными непрозрачными значениями.
CREATE TABLE IF NOT EXISTS commerce_orders (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  product TEXT NOT NULL CHECK (product IN ('history','day','export','watch','premium')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB','XTR')),
  policy_version TEXT NOT NULL,
  terms_json TEXT NOT NULL CHECK (json_valid(terms_json)),
  author_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('created','pending','paid','fulfilled','failed','cancelled','refund_pending','refunded')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Снимок предмета и владельца нельзя переписать задним числом, включая через ошибочный UPDATE.
CREATE TRIGGER IF NOT EXISTS commerce_order_snapshot_immutable
BEFORE UPDATE OF id,owner_id,product,amount_minor,currency,policy_version,terms_json,author_id,created_at ON commerce_orders
BEGIN SELECT RAISE(ABORT, 'order snapshot is immutable'); END;
CREATE INDEX IF NOT EXISTS commerce_orders_owner_time ON commerce_orders(owner_id,created_at);
CREATE INDEX IF NOT EXISTS commerce_orders_status_time ON commerce_orders(status,updated_at);

CREATE TABLE IF NOT EXISTS commerce_payment_events (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES commerce_orders(id),
  event_type TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(provider,provider_event_id)
);
CREATE INDEX IF NOT EXISTS commerce_payment_events_order ON commerce_payment_events(order_id,received_at);

CREATE TABLE IF NOT EXISTS commerce_entitlements (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES commerce_orders(id),
  owner_id TEXT NOT NULL,
  product TEXT NOT NULL CHECK (product IN ('history','day','export','watch','premium')),
  author_id TEXT,
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS commerce_entitlements_owner_expiry ON commerce_entitlements(owner_id,expires_at);

-- Атомарное бронирование ветки; истёкшие строки не учитываются и могут быть переиспользованы.
CREATE TABLE IF NOT EXISTS commerce_comment_branches (
  owner_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','opened')),
  reservation_id TEXT,
  expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_id,post_id),
  CHECK ((state='pending' AND reservation_id IS NOT NULL) OR (state='opened' AND reservation_id IS NULL))
);
CREATE INDEX IF NOT EXISTS commerce_comment_branches_expiry ON commerce_comment_branches(expires_at_ms);
