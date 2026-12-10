-- 0047_nudge_export_meta.sql — add export_shape/export_meta to `nudge`, so the
-- WhatsApp export can carry the REAL structured numbers a message was built
-- from (shape + e.g. gap/target/progress/days-left), not just composed prose.
--
--   - Real incident 2026-09-29..10-01: a standalone script downstream of the
--     WhatsApp export was reverse-engineering these numbers from the
--     exported prose text via regex, and broke every time TARA's own
--     composer legitimately produced a different phrasing (phase variants,
--     partial-completion edge cases). The structural fix is to export the
--     real numbers directly instead of ever parsing them back out of a
--     sentence — this migration is what makes that number available to
--     listAlreadyExportedRows (agent/whatsappExport.js), which deliberately
--     reads the Nudge's own already-claimed state rather than recomposing
--     content (recomposing would re-run SARA's day-level dedup and risk a
--     DIFFERENT message on a second look of the same real send).
--   - export_shape: the shape this Nudge's content was built as
--     ('sara_digest' | 'eyes_inactivity' | 'rural_commission' | one of
--     buildEmailContent's ordinary shapes) — set once, at the moment
--     buildWhatsAppExportRows first composes+claims this Nudge for export.
--   - export_meta: that shape's real structured fields, as a JSON object
--     (e.g. targetGapMeta/eyesMeta/ruralCommissionMeta/focusDigestMeta).
--   - Both nullable, set only by the export path — ordinary plan/nudge
--     creation and the internal email/SMS send paths never touch them.
--   - Plain ADD COLUMN, no CHECK constraint involved, so no table rebuild
--     needed (unlike db/migrations/0046_rm_role.sql's role CHECK change).

ALTER TABLE nudge ADD COLUMN export_shape TEXT;
ALTER TABLE nudge ADD COLUMN export_meta TEXT;
