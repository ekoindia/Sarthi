-- 0003_payments.sql — orders + payments (Factory mock-payments pack).
CREATE TABLE IF NOT EXISTS orders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER,
  amount_minor INTEGER NOT NULL,          -- store money as integer minor units
  currency     TEXT NOT NULL DEFAULT 'INR',
  status       TEXT NOT NULL DEFAULT 'created', -- created | paid | declined | refunded
  provider_ref TEXT,
  created_at   INTEGER NOT NULL
);
