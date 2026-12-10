-- 0031_focus_digest_learning.sql — real per-send variant tracking + a real
-- aggregate performance table, per explicit user request 2026-08-27: "the
-- messages also should be different, not the same type... and it should
-- learn with every run which message is reaching and enhancing and modify
-- it." Two real, measurable signals (jobs/focusDigest/variants.js):
--   - "reaching": did the real WhatsApp send actually succeed (action =
--     'messaged' vs 'send_failed') — already in csp_focus_digest_action,
--     now also attributed to a specific variant.
--   - "enhancing": did this CSP's real focus-scheme progress_value go UP
--     since the LAST time they were sent a digest — the only honest,
--     measurable "did this actually help" signal available (WhatsApp gives
--     no open/read receipt this app can see; real subsequent business
--     progress is what's real here, same principle E.Y.E.S/Eric already
--     use — a real ledger, not a vanity metric).
-- `progress_value_at_send` is the baseline the NEXT day's run compares
-- against to detect real movement.
ALTER TABLE csp_focus_digest_action ADD COLUMN variant_key TEXT;
ALTER TABLE csp_focus_digest_action ADD COLUMN progress_value_at_send INTEGER;

-- One row per (business, variant) — the real, growing record runner.js's
-- pickVariant() (variants.js) selects against every send. Business-wide
-- rather than per-CSP: any single CSP only ever gets one real data point a
-- day, far too sparse to learn from alone — pooling across the whole
-- roster is what makes the signal real.
CREATE TABLE focus_digest_variant_stat (
  business_id       TEXT NOT NULL REFERENCES business(id),
  variant_key       TEXT NOT NULL,
  sent_count        INTEGER NOT NULL DEFAULT 0,
  delivered_count   INTEGER NOT NULL DEFAULT 0,
  progressed_count  INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (business_id, variant_key)
);
