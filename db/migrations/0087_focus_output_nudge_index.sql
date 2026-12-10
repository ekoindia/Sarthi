-- 0087_focus_output_nudge_index.sql — csp_focus_output is looked up by nudge_id on every send and by the backfill's "already
-- recorded?" check. Without this index each lookup scanned the whole table (65k+ rows), which pinned the CPU and made the
-- container fail its health check. One row per nudge at most, so the index is unique.
CREATE UNIQUE INDEX IF NOT EXISTS ux_focus_output_nudge ON csp_focus_output (nudge_id) WHERE nudge_id IS NOT NULL;
