-- 0015_whatsapp_templates.sql — saved WhatsApp (goinfinito) template
-- definitions, so a Job's WhatsApp channel can be authored by picking a
-- template + filling in its variables in the UI, instead of hand-typing
-- "<numeric id>~var1~var2~..." and risking the "Incorrect Template Details"
-- error from getting the variable count/order wrong. `variables` is a JSON
-- array of variable labels IN ORDER (e.g. ["CSP Name","CSP Code","Days
-- Inactive"]) — purely descriptive metadata the UI uses to build the
-- template string; the actual send still goes through the exact same
-- channel.template string mechanism a Job already has (no runner change).

CREATE TABLE IF NOT EXISTS whatsapp_template (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES business(id),
  name          TEXT NOT NULL,
  template_id   TEXT NOT NULL,
  variables     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  deleted_at    INTEGER,
  UNIQUE (business_id, name)
);

CREATE INDEX IF NOT EXISTS ix_whatsapp_template_business ON whatsapp_template (business_id);
