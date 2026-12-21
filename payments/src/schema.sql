CREATE TABLE IF NOT EXISTS watch_stock (
 id text PRIMARY KEY, name text NOT NULL, image text NOT NULL,
 sgd integer NOT NULL CHECK(sgd>0), myr integer NOT NULL CHECK(myr>0),
 enabled boolean NOT NULL DEFAULT true,
 state text NOT NULL DEFAULT 'available' CHECK(state IN ('available','reserved','sold')),
 reserved_by uuid
);
CREATE TABLE IF NOT EXISTS watch_orders (
 id uuid PRIMARY KEY, watch_id text NOT NULL REFERENCES watch_stock(id),
 name text NOT NULL, currency text NOT NULL CHECK(currency IN ('sgd','myr')),
 amount integer NOT NULL CHECK(amount>0), state text NOT NULL DEFAULT 'creating',
 session_id text UNIQUE, checkout_payload jsonb NOT NULL,
 customer jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payment_events (
 id text PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS order_outbox (
 order_id uuid NOT NULL REFERENCES watch_orders(id), kind text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
 PRIMARY KEY(order_id,kind)
);
