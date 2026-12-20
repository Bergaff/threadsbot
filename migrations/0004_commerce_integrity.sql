-- Защитные инварианты новых таблиц. Не проверяет подпись провайдера и не принимает оплаты.
CREATE TABLE IF NOT EXISTS commerce_payment_charges (
  provider TEXT NOT NULL,
  charge_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES commerce_orders(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB','XTR')),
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

-- Одно право создаётся только для оплаченного заказа того же владельца, продукта и автора.
CREATE TRIGGER IF NOT EXISTS commerce_entitlement_matches_paid_order
BEFORE INSERT ON commerce_entitlements
WHEN NOT EXISTS (
  SELECT 1 FROM commerce_orders o WHERE o.id=NEW.order_id AND o.owner_id=NEW.owner_id
    AND o.product=NEW.product AND o.author_id IS NEW.author_id AND o.status IN ('paid','fulfilled')
)
BEGIN SELECT RAISE(ABORT, 'entitlement must match paid order'); END;

-- Для продления создаётся новое право по новому заказу; возврат меняет только revoked_at.
CREATE TRIGGER IF NOT EXISTS commerce_entitlement_identity_immutable
BEFORE UPDATE OF id,order_id,owner_id,product,author_id,starts_at,expires_at ON commerce_entitlements
BEGIN SELECT RAISE(ABORT, 'entitlement is immutable'); END;
