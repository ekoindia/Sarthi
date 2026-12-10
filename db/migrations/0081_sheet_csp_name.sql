-- 0081 — the CSP's name as the Calling Sheet has it, so agents can read everything they need from sheet_csp.
ALTER TABLE sheet_csp ADD COLUMN csp_name TEXT;
-- everything else the sheet has for a CSP (month-by-month commission, slabs, scores, loan leads …), so sheet_csp is the complete copy
ALTER TABLE sheet_csp ADD COLUMN extra TEXT;
