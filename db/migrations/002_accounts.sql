-- Customer accounts (email + password). Forward-only and additive.
-- Passwords are stored only as salted scrypt hashes. Session tokens are stored only as SHA-256 hashes.

CREATE TABLE IF NOT EXISTS users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL,
  email_norm     text NOT NULL UNIQUE,          -- lower-cased, trimmed: the uniqueness key
  password_hash  text NOT NULL,
  name           text NOT NULL,
  whatsapp       text,
  address        text,
  pincode        char(6),
  her_name       text,
  her_notes      text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS user_sessions_expiry ON user_sessions (expires_at);

-- Rolling log used for brute-force limits. Holds hashed keys only (no raw emails or IPs).
CREATE TABLE IF NOT EXISTS auth_attempts (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('login','signup')),
  key_hash    text NOT NULL,
  ok          boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_attempts_lookup ON auth_attempts (kind, key_hash, created_at);

-- Orders keep existing when an account is deleted (financial records); they are just detached from the person.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_user_created ON orders (user_id, created_at DESC);
