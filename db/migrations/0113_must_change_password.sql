-- 0113 — a login made by an admin for someone else must get a new password, chosen by its owner, at the first sign-in.
-- 1 = the person has not chosen their own password yet; every page except "set your password" is closed to them until they do.
ALTER TABLE user ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1));
