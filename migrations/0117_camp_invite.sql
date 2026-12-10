-- 0117 — camp invites go out with TARA's daily WhatsApp (8 Dec 2026): the day before its camp, each CSP gets the place, the PIN,
-- whose CSP point is there, what to offer and whom to tell in the evening. A camp is claimed for the message exactly once.
ALTER TABLE csp_camp ADD COLUMN messaged_at INTEGER;
ALTER TABLE csp_camp ADD COLUMN messaged_day TEXT;
