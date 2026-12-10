-- 0068_login_day.sql — "Login Day" calls: a circle (LHO) has a login day; on the call date the Voxbot voice AI phones every CSP of that
-- circle to inform them. An operator tells TARA the circle + dates + the schemes to mention; TARA plans the calls; a sender on the
-- rack (voxbot_login_day_send.py) hands them to the Voxbot platform and reports back. TARA never calls anyone itself and never holds
-- the Voxbot credentials.
CREATE TABLE login_day (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  circle       TEXT NOT NULL,                -- the Calling Sheet's "Circle (LHO)", e.g. 'Patna' (= csp_branch.lho)
  login_date   TEXT NOT NULL,                -- the circle's login day (YYYY-MM-DD)
  call_date    TEXT NOT NULL,                -- the day the calls are placed (YYYY-MM-DD); on or before login_date
  scheme_text  TEXT NOT NULL,                -- what the AI says is the target scheme, e.g. 'PMJJBY aur PMSBY'
  status       TEXT NOT NULL CHECK (status IN ('scheduled','calling','done','cancelled')),
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  cancelled_at INTEGER
);
CREATE INDEX ix_login_day_due ON login_day (status, call_date);

-- One row per CSP to be phoned. `call_id` is OUR tracking id: Voxbot sends it back in its callbacks.
CREATE TABLE login_day_call (
  id                    TEXT PRIMARY KEY,
  login_day_id          TEXT NOT NULL,
  business_id           TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  csp_code              TEXT NOT NULL,
  name                  TEXT NOT NULL,
  mobile                TEXT,                 -- 10 digits
  branch_name           TEXT,
  scheme_name           TEXT NOT NULL,
  call_id               TEXT NOT NULL UNIQUE,
  status                TEXT NOT NULL CHECK (status IN ('planned','claimed','queued','failed','skipped')),
  detail                TEXT,
  batch_id              TEXT,                 -- Voxbot's batch id once it accepted the call
  planned_at            INTEGER NOT NULL,
  claimed_at            INTEGER,
  handed_at             INTEGER,
  result                TEXT,                 -- what Voxbot later reports about the call (webhook), raw JSON
  result_at             INTEGER,
  UNIQUE (login_day_id, micro_entrepreneur_id)
);
CREATE INDEX ix_login_day_call_status ON login_day_call (login_day_id, status);
