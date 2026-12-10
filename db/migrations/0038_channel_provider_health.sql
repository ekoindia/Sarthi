-- 0038_channel_provider_health.sql — a real circuit breaker for the message
-- channels (adapters.js#resolveMessageSender). Found live 2026-08-31: the
-- configured Email account has been dead for 4+ real days ("Too many login
-- attempts" from Gmail), and the app kept blindly retrying it — 3,663 real
-- send attempts, 0 successes, no mechanism anywhere to notice "this
-- provider is down" and back off. That also makes the real underlying
-- problem worse: thousands of rapid failed SMTP logins from one server
-- looks like a compromised-account attack to Google's own abuse detection.
--
-- One row per (business, channel) — scoped the same way business_channel_
-- setting already is, but kept as its own table so this circuit-breaker
-- state is a separate concern from the credential row itself.
CREATE TABLE channel_provider_health (
  business_id           TEXT NOT NULL REFERENCES business(id),
  channel                TEXT NOT NULL CHECK (channel IN ('email','whatsapp','sms')),
  consecutive_failures   INTEGER NOT NULL DEFAULT 0,
  paused_until           INTEGER,
  last_error             TEXT,
  last_checked_at        INTEGER,
  PRIMARY KEY (business_id, channel)
);
