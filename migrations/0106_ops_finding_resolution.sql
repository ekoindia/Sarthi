-- 0106 - what became of each problem the watchdog found: how it ended (the words recorded when the check passed again) and, when someone fixed it by hand, what was done.
-- Telemetry shows these as "Problems solved", so a problem that comes back can be read against how it was solved last time.
ALTER TABLE ops_finding ADD COLUMN resolution TEXT;
ALTER TABLE ops_finding ADD COLUMN fix_note TEXT;
