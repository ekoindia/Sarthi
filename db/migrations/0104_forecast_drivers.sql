-- 0104 - the commission projection, version 2 (apps/server/src/jobs/commissionForecast/driverModel.js).
--   forecast_month.model   which model froze the estimate: the first runs froze 'v1'; an unposted month is re-frozen once by 'v2' (a month SBI has posted is never touched)
--   forecast_overlay       the language model's bounded view of events that are not in the numbers (festivals, SBI strikes, floods, policy changes), kept with its sources and
--                          shown beside the deterministic estimate, never mixed into it
ALTER TABLE forecast_month ADD COLUMN model TEXT NOT NULL DEFAULT 'v1';

CREATE TABLE forecast_overlay (
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  month       TEXT NOT NULL,
  adjust_pct  REAL NOT NULL CHECK (adjust_pct BETWEEN -3 AND 3),
  summary     TEXT NOT NULL,
  events      TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (business_id, month)
);
