-- 0065 — the queued invite email carries its button (link + label); the EKO email platform draws the button itself.
ALTER TABLE workspace_invite_email ADD COLUMN cta_url TEXT;
ALTER TABLE workspace_invite_email ADD COLUMN cta_text TEXT;
