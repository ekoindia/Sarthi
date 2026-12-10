-- 0098 — an AI-calling day (a "login day") is always part of a campaign. A scheme campaign made it from its call days; a login day made on its own now has a
-- campaign of its own, kind 'login_day'. The link is one declared column on the call day (login_day.campaign_id -> campaign.id) instead of a separate bridge table.
ALTER TABLE campaign ADD COLUMN kind TEXT NOT NULL DEFAULT 'scheme_push' CHECK (kind IN ('scheme_push', 'login_day'));
ALTER TABLE login_day ADD COLUMN campaign_id TEXT REFERENCES campaign (id);

-- call days a scheme campaign made: copy the link from the bridge table
UPDATE login_day SET campaign_id = (SELECT b.campaign_id FROM campaign_login_day b WHERE b.login_day_id = login_day.id) WHERE campaign_id IS NULL;

-- call days made on their own: one campaign each (same id as the day, with a prefix), carrying the day's circle, date, status and who made it
INSERT INTO campaign (id, business_id, name, circle, dates, apy_per_day, pmjjby_per_day, pmsby_per_day, channels, status, note, created_by, created_at, activated_at, cancelled_at, kind)
  SELECT 'ld-' || d.id, d.business_id, 'Login Day - ' || d.circle || ' ' || d.call_date, d.circle, json_array(d.call_date), 0, 0, 0, '["ai_call"]',
         CASE d.status WHEN 'cancelled' THEN 'cancelled' WHEN 'done' THEN 'done' ELSE 'active' END,
         'Made from a Login Day: ' || d.scheme_text, d.created_by, d.created_at, d.created_at, d.cancelled_at, 'login_day'
    FROM login_day d WHERE d.campaign_id IS NULL;
UPDATE login_day SET campaign_id = 'ld-' || id WHERE campaign_id IS NULL;

CREATE INDEX ix_login_day_campaign ON login_day (campaign_id);
DROP TABLE campaign_login_day;
