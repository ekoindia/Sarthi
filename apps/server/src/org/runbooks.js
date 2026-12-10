'use strict';

// An alert that says only "something is wrong" is half an alert. Every watchdog finding gets an OWNER (the kind of person who acts on it; roles, not names) and a RUNBOOK
// (what to check first, in order), matched by the start of its check key. Unknown keys get the general one. Nothing here changes a finding; it only says what to do about it.

const RACK = 'Operations (the rack server)';
const DATA = 'Operations (data copies)';
const OPERATOR = 'Operator (TARA admin)';

// [key prefix, owner, steps]. The first prefix that matches wins, so the specific ones come before the general ones.
const BOOK = [
  ['send_not_started', RACK, ['Open the sender log on the rack (daily_send_cron.log).', 'Check the cron line for daily_whatsapp_send.py is still there.', 'Run the sender by hand once the cause is fixed.']],
  ['send_aborted', RACK, ['Read the detail: it says how far the send got.', 'Messages claimed but not sent are safe to re-offer; check the sender log for the reason it stopped.', 'Do not send twice: look at "sent" before re-running.']],
  ['send_stalled', RACK, ['Check the sender process is still running on the rack.', 'If it is hung, stop it and re-run; unsent claimed messages are offered again.']],
  ['send_unaccounted', RACK, ['Some messages were taken by the sender but not reported back as sent or failed.', 'Compare the sender log with the WhatsApp platform history for those numbers before anything is re-sent.', 'Never re-send a message without checking it did not go.']],
  ['send_failures', RACK, ['Open the Messages page, filter failed, read the reason on a few.', 'Common causes: a number not on WhatsApp, a template problem, the platform being down.']],
  ['send_unclassified', RACK, ['The sender put these in an "other" bucket: read the shape in its log and extend its rules.']],
  ['email_', RACK, ['Open daily_email_cron.log on the rack.', 'Check the email platform key and login, and the Gmail quota.', 'The second daily run retries refused emails.']],
  ['no_plan_today', OPERATOR, ['Open Agents and check the daily planner and data copy ran.', 'If the SBI copy is missing, the planner has nothing fresh to work from: fix that first, then run the daily partner check.']],
  ['source_sync_failed', DATA, ['Open Settings, Source sync issues, and read the error of the last run.', 'Check the rack copy of csp_data.db is present and recent.', 'Run the sync again from Settings once fixed.']],
  ['source_sync_missing', DATA, ['It is due at 09:50 IST. Check the rack copy of the SBI database finished its own rebuild first.', 'The agents use yesterday\'s numbers until this runs.']],
  ['source_db_', DATA, ['Check the rack file csp_data.db is mounted and recently updated.', 'The daily SBI download and rebuild on the rack may have failed.']],
  ['source_daily_lag', DATA, ['The newest day in the source is more than 2 days old: check the daily SBI report download on the rack.']],
  ['accuracy_mismatch', DATA, ['TARA\'s numbers differ from the source for some CSPs. Open the sync issues list, check a few against the SBI report, then re-run the sync.']],
  ['snapshot_stale', DATA, ['The Calling Sheet copy has not completed. Check Google access and that the sheet is still shared with TARA.']],
  ['sheet_sync_', OPERATOR, ['Open Sheet syncs, read the last error of the named sync.', 'Check the sheet is still shared and its columns have not changed.']],
  ['job_failed_', OPERATOR, ['Open Automation rules, find the job, read its last error, fix, then Run now.']],
  ['job_stale_', OPERATOR, ['Open Automation rules: is the job enabled and its time set? Run it by hand to see if it works.']],
  ['sweep_before_sync', OPERATOR, ['The planner ran before the data was in. Check the order on the Schedule page and re-run the daily partner check after the sync.']],
  ['login_day_', RACK, ['Check voxbot_login_day_send.py on the rack (login_day_cron.log) and that the Voxbot credentials in its .env are valid.', 'Calls are never retried automatically after a timeout: check Voxbot history before re-placing.']],
  ['backup_', RACK, ['Run backup.sh by hand and read its output.', 'Check disk space and that backup_status.json is written.', 'Do not rely on a backup that failed its integrity check.']],
  ['growth_stale', OPERATOR, ['Open Agents, Growth scoring: read the last error, then run it by hand from Schedule.']],
  ['rm_plan_missing', OPERATOR, ['Growth scoring must finish first. Check it, then run the RM plan from Schedule.']],
  ['forecast_stale', OPERATOR, ['Open Schedule, Commission forecast: read the last error and run it by hand.']],
  ['opportunities_stale', OPERATOR, ['Open Schedule, Opportunity engine: read the last error and run it by hand.']],
  ['context_stale', OPERATOR, ['The CSP agent context refresh has not run. Check the Agents page for the context refresh and run it from Schedule.']],
  ['output_unrecorded', OPERATOR, ['No action needed if it is small: the hourly backfill writes these records. Check again in an hour.']],
  ['sbi_feed_stale', OPERATOR, ['The SBI directives were not re-fed. Open Hierarchy and check the directives are in force; re-run the daily feed.']],
];

const GENERAL = ['Read the detail of the finding.', 'Open the Telemetry page and find the job it names; check its last run and error.', 'Fix the cause, then run the job by hand and confirm the alert clears on the next watchdog check (every 5 minutes).'];

/** { owner, runbook: [steps] } for a watchdog check key */
function runbookFor(checkKey) {
  const key = String(checkKey || '');
  const hit = BOOK.find(([prefix]) => key.startsWith(prefix));
  return hit ? { owner: hit[1], runbook: hit[2] } : { owner: OPERATOR, runbook: GENERAL };
}

module.exports = { runbookFor, BOOK, GENERAL };
