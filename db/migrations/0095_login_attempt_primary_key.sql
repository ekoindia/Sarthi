-- 0095 — login_attempt had no primary key (every table should have one). Rebuilt with an id; its rows and its index are kept.
CREATE TABLE login_attempt__pk (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL,
  at      INTEGER NOT NULL
);
INSERT INTO login_attempt__pk (account, at) SELECT account, at FROM login_attempt;
DROP TABLE login_attempt;
ALTER TABLE login_attempt__pk RENAME TO login_attempt;
CREATE INDEX login_attempt_account_at ON login_attempt (account, at);
