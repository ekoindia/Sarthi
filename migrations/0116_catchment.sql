-- 0116 — catchment: other CSPs near ours, and the camps our CSPs hold in those areas to win their customers (8 Dec 2026).
-- The list of nearby points comes from the field (Excel/CSV, scripts/camps/build_camp_plan.js --save). Camps are planned from it:
-- weak CSPs and the nearest places first, working days only. The RM sees them in the RM plan; the Workspace agent reads both
-- whenever someone asks how to grow a CSP, an RM's area or the business.
CREATE TABLE nearby_point (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES business(id),
  external_ref  TEXT NOT NULL,                 -- our CSP's code
  name          TEXT,                          -- the nearby CSP or point
  org           TEXT,                          -- its bank or company
  village       TEXT,
  pincode       TEXT,
  km            REAL,
  notes         TEXT,
  imported_at   INTEGER NOT NULL,
  imported_by   TEXT NOT NULL
);
CREATE INDEX ix_nearby_point_csp ON nearby_point (business_id, external_ref);

CREATE TABLE csp_camp (
  id               TEXT PRIMARY KEY,
  business_id      TEXT NOT NULL REFERENCES business(id),
  nearby_point_id  TEXT REFERENCES nearby_point(id) ON DELETE SET NULL,
  external_ref     TEXT NOT NULL,
  rm_name          TEXT,
  camp_date        TEXT NOT NULL CHECK (camp_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  place            TEXT NOT NULL,
  near             TEXT,
  km               REAL,
  standing         TEXT NOT NULL CHECK (standing IN ('weak', 'strong')),
  push             TEXT NOT NULL,                                    -- what to offer, least done first
  status           TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'skipped')),
  accounts         INTEGER,                                          -- opened at the camp, as the RM recorded
  enrolments       INTEGER,                                          -- insurance / APY at the camp
  note             TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX ix_csp_camp_day ON csp_camp (business_id, camp_date);
CREATE INDEX ix_csp_camp_csp ON csp_camp (business_id, external_ref);
CREATE INDEX ix_csp_camp_point ON csp_camp (nearby_point_id);

-- each of our CSPs' surroundings, from the same verified workbook: how many other CSPs and banking services are near it
CREATE TABLE csp_catchment (
  business_id      TEXT NOT NULL REFERENCES business(id),
  external_ref     TEXT NOT NULL,
  district         TEXT,
  roster_status    TEXT,
  catchment_status TEXT,
  pin              TEXT,
  csps_5km         INTEGER,
  csps_20km        INTEGER,
  services_20km    INTEGER,
  nearest_csp_km   REAL,
  imported_at      INTEGER NOT NULL,
  PRIMARY KEY (business_id, external_ref)
);
