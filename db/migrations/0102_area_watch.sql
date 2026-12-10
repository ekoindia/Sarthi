-- 0102 - the daily Area watch: where the CSPs are, the weather there, and strike or shutdown news for those areas (apps/server/src/areaWatch).
--   area_place       one row per district the CSPs sit in, with coordinates (found once, kept)
--   area_weather     one row per place per day: rain, heat, cold, wind, and the flags worked out from them (history is kept, so a slump can be explained later)
--   area_alert       one row per SBI strike or outage found by the daily news check (for now only SBI: its own staff strikes, industry-wide bank strikes that include SBI, and announced SBI downtime), with its source link and the dates it covers
--   area_watch_run   one row per daily run: what it found and whether it worked
CREATE TABLE area_place (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  district    TEXT NOT NULL,
  state       TEXT NOT NULL,
  lat         REAL,
  lon         REAL,
  csps        INTEGER NOT NULL DEFAULT 0,
  located_at  INTEGER,
  UNIQUE (business_id, state, district)
);

CREATE TABLE area_weather (
  place_id   TEXT NOT NULL REFERENCES area_place (id) ON DELETE CASCADE,
  date       TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  rain_mm    REAL,
  tmax       REAL,
  tmin       REAL,
  gust_kmh   REAL,
  code       INTEGER,
  flags      TEXT NOT NULL DEFAULT '[]',
  is_forecast INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (place_id, date)
);

CREATE TABLE area_alert (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('sbi_strike', 'sbi_outage', 'other')),
  area        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('confirmed', 'announced', 'rumour')),
  starts_on   TEXT NOT NULL,
  ends_on     TEXT,
  summary     TEXT NOT NULL,
  source_url  TEXT NOT NULL,
  found_on    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (business_id, kind, area, starts_on, source_url)
);
CREATE INDEX ix_area_alert_biz ON area_alert (business_id, starts_on);

CREATE TABLE area_watch_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  trigger     TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  places      INTEGER NOT NULL DEFAULT 0,
  weather_rows INTEGER NOT NULL DEFAULT 0,
  alerts      INTEGER NOT NULL DEFAULT 0,
  error       TEXT
);
CREATE INDEX ix_area_watch_run_biz ON area_watch_run (business_id, started_at);
