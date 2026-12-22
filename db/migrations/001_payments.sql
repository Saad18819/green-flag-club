-- Payments schema (Postgres 14+). Forward-only; every statement is additive (no drops) so it is safe on existing data.
-- All money is integer paise (INR minor units). All timestamps are UTC.

CREATE TABLE IF NOT EXISTS orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref              text NOT NULL UNIQUE,
  status           text NOT NULL DEFAULT 'pending_payment'
                   CHECK (status IN ('pending_payment','paid','expired','cancelled','refunded','disputed')),
  currency         char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  subtotal_paise   integer NOT NULL CHECK (subtotal_paise > 0),
  tag_paise        integer NOT NULL DEFAULT 0 CHECK (tag_paise >= 0),
  shipping_paise   integer NOT NULL DEFAULT 0 CHECK (shipping_paise >= 0),
  discount_paise   integer NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  total_paise      integer NOT NULL CHECK (total_paise > 0 AND total_paise <= 5000000),
  snapshot         jsonb NOT NULL,            -- immutable: tier, items, unit prices, rules applied
  customer_name    text NOT NULL,
  whatsapp         text NOT NULL,
  address          text NOT NULL,
  pincode          char(6) NOT NULL,
  period_due       date,
  note             text,
  name_tag         text,
  idempotency_key  text NOT NULL UNIQUE,
  request_fingerprint text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  paid_at          timestamptz,
  CONSTRAINT total_adds_up CHECK (total_paise = subtotal_paise + tag_paise + shipping_paise - discount_paise)
);
CREATE INDEX IF NOT EXISTS orders_whatsapp_created ON orders (whatsapp, created_at);

CREATE TABLE IF NOT EXISTS payment_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          uuid NOT NULL UNIQUE REFERENCES orders(id),
  provider          text NOT NULL DEFAULT 'razorpay',
  provider_order_id text UNIQUE,
  amount_paise      integer NOT NULL CHECK (amount_paise > 0),
  currency          char(3) NOT NULL,
  status            text NOT NULL DEFAULT 'created' CHECK (status IN ('created','provider_order_created')),
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- One row per provider payment (a customer may try several payments against one provider order).
CREATE TABLE IF NOT EXISTS payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders(id),
  provider_payment_id text NOT NULL UNIQUE,
  status              text NOT NULL CHECK (status IN ('created','authorized','captured','failed','partially_refunded','refunded','disputed')),
  amount_paise        integer NOT NULL CHECK (amount_paise > 0),
  refunded_paise      integer NOT NULL DEFAULT 0 CHECK (refunded_paise >= 0 AND refunded_paise <= amount_paise),
  currency            char(3) NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_order ON payments (order_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider_event_id text PRIMARY KEY,         -- x-razorpay-event-id: dedupe key
  event_type        text NOT NULL,
  provider_order_id text,
  provider_payment_id text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  outcome           text
);

CREATE TABLE IF NOT EXISTS fulfillment_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL UNIQUE REFERENCES orders(id),
  fulfillment_key text NOT NULL UNIQUE,       -- 'box:' || order id
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','packed','shipped','delivered','cancelled')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES payments(id),
  amount_paise       integer NOT NULL CHECK (amount_paise > 0),
  status             text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','pending','processed','failed')),
  provider_refund_id text UNIQUE,
  idempotency_key    text NOT NULL UNIQUE,
  reason             text NOT NULL,
  actor              text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outbox_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type        text NOT NULL,
  dedupe_key  text NOT NULL UNIQUE,
  payload     jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','dead')),
  attempts    integer NOT NULL DEFAULT 0,
  run_at      timestamptz NOT NULL DEFAULT now(),
  last_error  text
);

CREATE TABLE IF NOT EXISTS discrepancies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  ref         text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (kind, ref)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id         bigserial PRIMARY KEY,
  actor      text NOT NULL,
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
