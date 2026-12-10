-- 0075_login_attempt.sql — failed sign-in attempts, per account name typed (known or not, so the answer never reveals which exist).
-- Used to pause guessing against one account even when it comes from many addresses. Old rows are cleared as new ones arrive.
CREATE TABLE login_attempt (
  account TEXT NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX login_attempt_account_at ON login_attempt (account, at);
