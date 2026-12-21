-- Apply in a single D1 batch. Never execute individual lines in the dashboard.
-- Foreign key references are checked at commit, after restoring the original IDs.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE store_0008_orders AS SELECT * FROM commerce_orders;
CREATE TABLE store_0008_charges AS SELECT * FROM commerce_payment_charges;
DROP TRIGGER commerce_entitlement_matches_paid_order;
DROP TABLE commerce_payment_charges;
DROP TABLE commerce_orders;
CREATE TABLE IF NOT EXISTS commerce_orders (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  product TEXT NOT NULL CHECK (product IN ('history','day','export','watch','premium')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB','EUR','XTR')),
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

CREATE UNIQUE INDEX IF NOT EXISTS store_one_checkout ON commerce_orders(owner_id,product,ifnull(author_id,'')) WHERE status IN ('created','pending');
CREATE TABLE IF NOT EXISTS commerce_payment_charges (
  provider TEXT NOT NULL,
  charge_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES commerce_orders(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB','EUR','XTR')),
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY(provider,charge_id)
);
CREATE INDEX IF NOT EXISTS commerce_payment_charges_order ON commerce_payment_charges(order_id);

CREATE TRIGGER IF NOT EXISTS commerce_charge_matches_order
BEFORE INSERT ON commerce_payment_charges
WHEN NOT EXISTS (
  SELECT 1 FROM commerce_orders o WHERE o.id=NEW.order_id
    AND o.amount_minor=NEW.amount_minor AND o.currency=NEW.currency
)
BEGIN SELECT RAISE(ABORT, 'charge must match order amount and currency'); END;
CREATE TRIGGER IF NOT EXISTS commerce_charge_immutable
BEFORE UPDATE ON commerce_payment_charges
BEGIN SELECT RAISE(ABORT, 'charge is immutable'); END;

CREATE TRIGGER IF NOT EXISTS commerce_entitlement_matches_paid_order
BEFORE INSERT ON commerce_entitlements
WHEN NOT EXISTS (
  SELECT 1 FROM commerce_orders o WHERE o.id=NEW.order_id AND o.owner_id=NEW.owner_id
    AND o.product=NEW.product AND o.author_id IS NEW.author_id AND o.status IN ('paid','fulfilled')
)
BEGIN SELECT RAISE(ABORT, 'entitlement must match paid order'); END;

INSERT INTO commerce_orders SELECT * FROM store_0008_orders;
INSERT INTO commerce_payment_charges SELECT * FROM store_0008_charges;
DROP TABLE store_0008_charges;
DROP TABLE store_0008_orders;
