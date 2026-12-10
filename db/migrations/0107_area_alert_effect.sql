-- 0107 - SBI news is wider than strikes and outages: anything about SBI that could change what CSPs do or earn (rule and commission changes, payment rules, bank holidays, scheme drives, fraud and KYC notices).
--   topic      what it is about: disruption (strike or outage), policy, payments, holiday, scheme, security
--   effect     one plain sentence on what it could do to CSP activity or commission
--   direction  up, down or unclear: the way it is expected to push activity
ALTER TABLE area_alert ADD COLUMN topic TEXT NOT NULL DEFAULT 'disruption';
ALTER TABLE area_alert ADD COLUMN effect TEXT;
ALTER TABLE area_alert ADD COLUMN direction TEXT NOT NULL DEFAULT 'unclear';
