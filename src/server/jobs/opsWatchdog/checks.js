'use strict';

// The Ops Watchdog's checks. Each takes ctx = { db, sourceDb, sourceMeta, nowMs }
// and returns an array of problems [{ key, severity, title, detail }] — an
// empty array means that check passes. Every check exists because of a real
// failure from the week of 2026-09-28..10-06 that a human only noticed days
// later; the comment on each says which.
//
// `sourceDb` is the rack server's csp_data.db (the daily SBI-report-derived
// database the user designated the source of truth), opened read-only, or
// null when it can't be reached — checks that need it say so instead of
// silently passing.

const fs = require('node:fs');

const IST_OFFSET_MS = 5.5 * 3600 * 1000;
const HOUR = 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SCHEME_REFS = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];

function istParts(nowMs) {
  const d = new Date(nowMs + IST_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    monthLabel: `${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`,
  };
}

function istStartOfDayMs(nowMs) {
  const d = new Date(nowMs + IST_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - IST_OFFSET_MS;
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));
}

const ageHours = (nowMs, thenMs) => ((nowMs - thenMs) / HOUR).toFixed(1);

// Sheet Sync: the 2026-08-19 orphaned 'running' row froze PMJJBY/APY for 25
// days; stale scheme numbers then reached real CSPs in WhatsApp nudges.
function sheetSyncs({ db, nowMs }) {
  const out = [];
  const syncs = db.prepare('SELECT id, name FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL').all();
  const stale = [];
  const stuck = [];
  for (const s of syncs) {
    const lastOk = db.prepare("SELECT MAX(started_at) AS t FROM sheet_sync_run WHERE sheet_sync_id = ? AND status = 'completed'").get(s.id).t;
    if (!lastOk || nowMs - lastOk > 26 * HOUR) stale.push(`${s.name} (${lastOk ? ageHours(nowMs, lastOk) + 'h ago' : 'never'})`);
    const running = db
      .prepare("SELECT started_at FROM sheet_sync_run WHERE sheet_sync_id = ? AND status = 'running' AND started_at < ?")
      .get(s.id, nowMs - 30 * 60_000);
    if (running) stuck.push(s.name);
  }
  if (stale.length) out.push({ key: 'sheet_sync_stale', severity: 'crit', title: `${stale.length} sheet sync(s) have not completed in 26h`, detail: stale.join('; ') });
  if (stuck.length) out.push({ key: 'sheet_sync_stuck', severity: 'crit', title: `${stuck.length} sheet sync run(s) stuck in "running" over 30 min`, detail: stuck.join('; ') });
  return out;
}

// Agent Sweep / Insights: must have run in the last day, and ok. Plus the
// ordering rule the user set 2026-10-06: planning must start AFTER the day's
// sheet syncs finish, otherwise messages are planned from half-refreshed data
// (they used to start at the same minute).
function systemJobs({ db, nowMs }) {
  const out = [];
  if (!hasTable(db, 'job_schedule_state')) return out;
  const rows = db.prepare("SELECT job_name, enabled, last_run_started_at, last_run_ok, last_run_error FROM job_schedule_state WHERE job_name IN ('agentSweep','insights')").all();
  for (const r of rows) {
    if (!r.enabled) continue;
    if (!r.last_run_started_at || nowMs - r.last_run_started_at > 26 * HOUR) {
      out.push({ key: `job_stale_${r.job_name}`, severity: 'crit', title: `${r.job_name} has not run in 26h`, detail: r.last_run_started_at ? `last ran ${ageHours(nowMs, r.last_run_started_at)}h ago` : 'never ran' });
    } else if (r.last_run_ok === 0) {
      out.push({ key: `job_failed_${r.job_name}`, severity: 'crit', title: `${r.job_name} last run failed`, detail: r.last_run_error || 'no error recorded' });
    }
  }
  const sweep = rows.find((r) => r.job_name === 'agentSweep');
  if (sweep && sweep.last_run_started_at) {
    const dayStart = istStartOfDayMs(nowMs);
    const lastSync = db
      .prepare("SELECT MAX(finished_at) AS t FROM sheet_sync_run WHERE status = 'completed' AND started_at >= ?")
      .get(dayStart).t;
    if (lastSync && sweep.last_run_started_at >= dayStart && sweep.last_run_started_at < lastSync) {
      out.push({
        key: 'sweep_before_sync',
        severity: 'warn',
        title: "Today's planning started before the sheet syncs finished",
        detail: `planning started ${new Date(sweep.last_run_started_at).toISOString()}, last sync finished ${new Date(lastSync).toISOString()} — messages were planned from partly stale data`,
      });
    }
  }
  return out;
}

// The Calling Sheet copy runs every hour from 9 am to 8 pm IST (the RM dashboard marks who was called from it).
// During those hours it must have completed within the last 3 hours; otherwise within 26 hours.
function snapshots({ db, nowMs }) {
  if (!hasTable(db, 'csp_sheet_snapshot_run')) return [];
  const t = db.prepare("SELECT MAX(started_at) AS t FROM csp_sheet_snapshot_run WHERE status = 'completed'").get().t;
  const { minutes } = istParts(nowMs);
  const duringHours = minutes >= 9 * 60 + 45 && minutes <= 20 * 60;
  const limit = duringHours ? 3 * HOUR : 26 * HOUR;
  if (!t || nowMs - t > limit) {
    return [{ key: 'snapshot_stale', severity: 'warn', title: duringHours ? 'The Calling Sheet copy has not completed in 3h (it runs every hour)' : 'Full Calling Sheet snapshot has not completed in 26h', detail: t ? `last ${ageHours(nowMs, t)}h ago` : 'never' }];
  }
  return [];
}

// TARA's own copy of the SBI database is refreshed once a day at 09:50 IST. If it has not completed by 10:20, or the last
// run failed, every agent is planning from yesterday's numbers.
function sourceSyncFresh({ db, nowMs }) {
  if (!hasTable(db, 'source_sync_run')) return [];
  const out = [];
  const businesses = db.prepare("SELECT DISTINCT business_id FROM source_sync_run WHERE status = 'completed'").all();
  const { minutes } = istParts(nowMs);
  const dayStart = istStartOfDayMs(nowMs);
  for (const { business_id: b } of businesses) {
    const name = (db.prepare('SELECT name FROM business WHERE id = ?').get(b) || {}).name || b;
    const last = db.prepare("SELECT status, error, started_at FROM source_sync_run WHERE business_id = ? AND status <> 'running' ORDER BY started_at DESC LIMIT 1").get(b);
    if (last && last.status === 'failed') {
      out.push({ key: `source_sync_failed:${b}`, severity: 'crit', title: `The daily SBI database sync failed (${name})`, detail: last.error || 'no reason recorded' });
      continue;
    }
    if (minutes >= 10 * 60 + 20) {
      const today = db.prepare("SELECT 1 FROM source_sync_run WHERE business_id = ? AND status = 'completed' AND started_at >= ? LIMIT 1").get(b, dayStart);
      if (!today) out.push({ key: `source_sync_missing:${b}`, severity: 'warn', title: `Today's SBI database sync has not run yet (${name})`, detail: 'it is due at 09:50 IST; the agents are using the previous day’s numbers' });
    }
  }
  return out;
}

// The rack-server database itself must be fresh and reachable, or every
// accuracy check below is comparing against a stale reference.
function source({ sourceDb, sourceMeta, nowMs }) {
  if (!sourceDb || !sourceMeta) {
    return [{ key: 'source_db_unavailable', severity: 'warn', title: 'Cannot read the rack-server source database', detail: (sourceMeta && sourceMeta.error) || 'csp_data.db is not mounted/readable — accuracy checks are skipped until it is' }];
  }
  const out = [];
  if (nowMs - sourceMeta.mtimeMs > 30 * HOUR) {
    out.push({ key: 'source_db_stale', severity: 'crit', title: 'Source database (csp_data.db) was not refreshed in 30h', detail: `last updated ${ageHours(nowMs, sourceMeta.mtimeMs)}h ago — the daily SBI download/rebuild may have failed` });
  }
  const newest = sourceDb.prepare("SELECT MAX(date) AS d FROM daily_ftd WHERE date >= '2026-01-01'").get().d;
  const cutoff = istParts(nowMs - 2 * 24 * HOUR).date;
  if (!newest || newest < cutoff) {
    out.push({ key: 'source_daily_lag', severity: 'warn', title: 'Source daily activity is more than 2 days behind', detail: `newest daily_ftd date is ${newest || 'none'}` });
  }
  return out;
}

// The original problem: TARA sent a CSP "2 short" when the sheet said 12.
// Compare TARA's current scheme progress to the source database's monthly
// achievements. Only meaningful after the day's sheet syncs (11:00 IST) — before
// that TARA is a day behind the freshly rebuilt source by design.
function accuracy({ db, sourceDb, nowMs }) {
  if (!sourceDb) return [];
  const { minutes, monthLabel } = istParts(nowMs);
  if (minutes < 11 * 60 + 30) return [];

  const src = new Map();
  for (const r of sourceDb.prepare('SELECT code, pmjjby, pmsby, apy, pmjdy FROM monthly_achievements WHERE month = ?').all(monthLabel)) {
    src.set(r.code, r);
  }
  if (src.size === 0) return [];

  const rows = db
    .prepare(
      `SELECT me.external_ref AS code, me.full_name AS name, pa.external_ref AS ref, g.progress_value AS progress
         FROM goal g
         JOIN product_activity pa ON pa.id = g.product_activity_id
         JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
        WHERE g.status = 'active' AND g.deleted_at IS NULL AND me.deleted_at IS NULL
          AND pa.external_ref IN (${SCHEME_REFS.map(() => '?').join(',')})`
    )
    .all(...SCHEME_REFS);

  let checked = 0;
  const bad = [];
  for (const r of rows) {
    const s = src.get(r.code);
    if (!s) continue;
    checked += 1;
    const expected = Number(s[r.ref] ?? 0);
    if (Number(r.progress) !== expected) bad.push(`${r.code} ${r.ref}: TARA ${r.progress} vs source ${expected}`);
  }
  if (checked === 0) return [];
  const rate = bad.length / checked;
  if (rate <= 0.02) return [];
  return [
    {
      key: 'accuracy_mismatch',
      severity: rate > 0.2 ? 'crit' : 'warn',
      title: `${bad.length} of ${checked} scheme numbers in TARA differ from the source database (${(rate * 100).toFixed(1)}%)`,
      detail: bad.slice(0, 6).join('; '),
    },
  ];
}

// The external WhatsApp send: 2026-10-03/04 two runs claimed 15 and 1,452
// rows then died without sending or logging anything, and TARA's dashboard
// kept showing them as "sent". The sender now reports its run here, so the
// absence of a finished run is itself the alarm.
function whatsappSend({ db, nowMs }) {
  if (!hasTable(db, 'external_send_run')) return [];
  const { date, minutes } = istParts(nowMs);
  // the send starts at 11:10 IST and takes about half an hour: alarm if nothing has reported in by 11:50
  if (minutes < 11 * 60 + 50) return [];
  const out = [];
  const businesses = db.prepare("SELECT DISTINCT business_id FROM nudge WHERE channel = 'whatsapp' AND scheduled_for = ?").all(date);
  for (const { business_id: biz } of businesses) {
    const run = db
      .prepare("SELECT * FROM external_send_run WHERE business_id = ? AND channel = 'whatsapp' AND run_date = ? ORDER BY started_at DESC LIMIT 1")
      .get(biz, date);
    if (!run) {
      out.push({ key: 'send_not_started', severity: 'crit', title: "Today's WhatsApp send has not reported in", detail: `no run recorded for ${date} after 11:50 IST — the sender may not have started` });
      continue;
    }
    if (run.status === 'aborted') {
      out.push({ key: 'send_aborted', severity: 'crit', title: "Today's WhatsApp send aborted", detail: `${run.detail || 'no detail'} — ${run.claimed ?? '?'} claimed rows may be UNSENT` });
    } else if (run.status === 'running' && nowMs - run.updated_at > 20 * 60_000) {
      out.push({ key: 'send_stalled', severity: 'crit', title: "Today's WhatsApp send looks stalled", detail: `no progress for ${Math.round((nowMs - run.updated_at) / 60000)} min (claimed ${run.claimed ?? '?'}, sent so far ${run.sent ?? 0})` });
    } else if (run.status === 'completed') {
      const accounted = (run.sent || 0) + (run.failed || 0) + (run.unclassified || 0);
      if (run.claimed != null && accounted < run.claimed) {
        out.push({ key: 'send_unaccounted', severity: 'crit', title: 'Some claimed WhatsApp messages are unaccounted for', detail: `claimed ${run.claimed}, but only ${accounted} sent/failed/unclassified` });
      }
      if ((run.failed || 0) > 0) {
        out.push({ key: 'send_failures', severity: 'warn', title: `${run.failed} WhatsApp message(s) failed today`, detail: run.detail || '' });
      }
      if ((run.unclassified || 0) > 0) {
        out.push({ key: 'send_unclassified', severity: 'warn', title: `${run.unclassified} message(s) were not sent — unrecognized shape`, detail: 'left in the "other" bucket by the sender' });
      }
    }
  }
  return out;
}

// After the planning window, today must actually have planned messages.
function planToday({ db, nowMs }) {
  const { date, minutes } = istParts(nowMs);
  if (minutes < 11 * 60) return [];
  const n = db.prepare('SELECT COUNT(*) AS n FROM nudge WHERE scheduled_for = ?').get(date).n;
  if (n === 0) return [{ key: 'no_plan_today', severity: 'crit', title: 'No messages were planned for today', detail: `no nudge rows scheduled for ${date} after the 10:40 IST planning run` }];
  return [];
}

// The daily CSP email send (daily_email_send.py on the rack, over the email MCP): it runs at 11:20 IST and retries at 12:00,
// so by 12:20 it must have reported in. Before it was externalized, TARA's own email sender failed on a rejected Gmail login for
// weeks (19,295 failures) while the dashboard still listed those emails — nobody was told. This is that "tell us" for the new path.
function emailSend({ db, nowMs }) {
  if (!hasTable(db, 'external_send_run')) return [];
  const { date, minutes } = istParts(nowMs);
  if (minutes < 12 * 60 + 20) return [];
  const out = [];
  const businesses = db
    .prepare("SELECT DISTINCT business_id FROM nudge WHERE channel = 'email' AND scheduled_for = ? AND status IN ('planned', 'included_in_export')")
    .all(date);
  for (const { business_id: biz } of businesses) {
    const run = db
      .prepare("SELECT * FROM external_send_run WHERE business_id = ? AND channel = 'email' AND run_date = ? ORDER BY started_at DESC LIMIT 1")
      .get(biz, date);
    if (!run) {
      out.push({ key: 'email_not_started', severity: 'crit', title: "Today's CSP email send has not reported in", detail: `emails are planned for ${date} but the daily email job recorded no run by 12:20 IST — check the rack sender (daily_email_cron.log) and the email platform key/login` });
      continue;
    }
    if (run.status === 'aborted') {
      out.push({ key: 'email_aborted', severity: 'crit', title: "Today's CSP email send did not finish", detail: `${run.detail || 'no detail'} — ${run.claimed ?? '?'} claimed, ${run.sent ?? 0} sent, ${run.failed ?? 0} failed` });
    } else if (run.status === 'running' && nowMs - run.updated_at > 20 * 60_000) {
      out.push({ key: 'email_stalled', severity: 'crit', title: "Today's CSP email send looks stalled", detail: `no progress for ${Math.round((nowMs - run.updated_at) / 60_000)} min` });
    } else if (run.status === 'completed') {
      const accounted = (run.sent || 0) + (run.failed || 0);
      if (run.claimed != null && accounted < run.claimed) {
        out.push({ key: 'email_unaccounted', severity: 'crit', title: 'Some claimed CSP emails are unaccounted for', detail: `claimed ${run.claimed}, but only ${accounted} are recorded as sent or failed` });
      }
      if ((run.failed || 0) > 0) {
        out.push({ key: 'email_failures', severity: 'warn', title: `${run.failed} CSP email(s) failed today`, detail: run.detail || 'see the Status/Detail columns of today\'s sheet in email_sheets/ on the rack' });
      }
    }
  }
  return out;
}

// Login Day calls (voxbot_login_day_send.py on the rack): the sender looks every 5 minutes between 9 am and 7 pm IST, so a login day
// that is due must be picked up and handed over within minutes. Judged only while the sender is supposed to be running, and only after
// 20 minutes — long enough for a normal pick-up, short enough to matter.
function loginDayCalls({ db, nowMs }) {
  if (!hasTable(db, 'campaign_call')) return [];
  const { DAY } = require('../../loginDay/store');
  const { date, minutes } = istParts(nowMs);
  const out = [];
  const grace = 20 * 60_000;
  if (minutes >= 9 * 60 + 20 && minutes < 19 * 60) {
    const days = db.prepare(`${DAY} WHERE d.call_status IS NOT NULL AND d.date <= ? AND d.call_status IN ('scheduled','calling')`).all(date);
    for (const d of days) {
      const waiting = db.prepare("SELECT COUNT(*) AS n FROM campaign_call WHERE day_id = ? AND status IN ('planned','claimed')").get(d.id).n;
      const stale = nowMs - d.updated_at > grace;
      if (d.status === 'scheduled' && stale) {
        out.push({ key: `login_day_not_started:${d.id}`, severity: 'crit', title: `${d.circle} login-day calls have not started`, detail: `due ${d.call_date}, but the sender has not picked them up — check voxbot_login_day_send.py on the rack (login_day_cron.log) and the Voxbot credentials` });
      } else if (waiting > 0 && stale) {
        out.push({ key: `login_day_waiting:${d.id}`, severity: 'crit', title: `${waiting} ${d.circle} login-day call(s) are still waiting`, detail: 'handed over to nobody yet — the sender may be unable to reach Voxbot or was refused its credentials' });
      }
    }
  }
  for (const d of db.prepare(`${DAY} WHERE d.call_status IS NOT NULL AND d.date = ? AND d.call_status IN ('calling','done')`).all(date)) {
    const failed = db.prepare("SELECT COUNT(*) AS n FROM campaign_call WHERE day_id = ? AND status = 'failed'").get(d.id).n;
    if (failed > 0) out.push({ key: `login_day_failed:${d.id}`, severity: 'warn', title: `${failed} ${d.circle} login-day call(s) failed`, detail: 'see each call on the Login Day screen for the reason' });
  }
  return out;
}

// The nightly database backup (backup.sh on the rack, 02:00) writes backup_status.json next to the mirrored data after every run:
// { status, at, file, bytes, live_bytes, integrity }. A backup that did not run, was cut short, or does not pass SQLite's own
// integrity check is not a backup — and nobody finds out until the day the restore is needed. So this checks all of that.
const BACKUP_STATUS_PATH = process.env.BACKUP_STATUS_PATH || '/app/data/ops_feed/backup_status.json';
const BACKUP_MAX_AGE_HOURS = 9; // backups run every 6 hours (02:00, 08:00, 14:00, 20:00)

function backups({ nowMs, backupStatusPath = BACKUP_STATUS_PATH }) {
  let raw;
  try {
    raw = fs.readFileSync(backupStatusPath, 'utf8');
  } catch {
    return [{ key: 'backup_unknown', severity: 'warn', title: 'No backup report found', detail: 'backup.sh has not written backup_status.json yet. If the nightly 02:00 backup has run before, check /home/shumit/ORCH_NEW/backup.sh and its cron line.' }];
  }
  let st;
  try {
    st = JSON.parse(raw);
  } catch {
    return [{ key: 'backup_unreadable', severity: 'warn', title: 'The backup report is damaged', detail: 'backup_status.json could not be read — run backup.sh by hand and check its output.' }];
  }
  const out = [];
  const at = Date.parse(st.at);
  if (st.status !== 'ok') {
    out.push({ key: 'backup_failed', severity: 'crit', title: 'The last database backup failed', detail: String(st.detail || 'no reason recorded').slice(0, 300) });
  }
  if (!Number.isFinite(at) || nowMs - at > BACKUP_MAX_AGE_HOURS * HOUR) {
    out.push({ key: 'backup_stale', severity: 'crit', title: 'The database has not been backed up recently', detail: Number.isFinite(at) ? `the last good backup is ${ageHours(nowMs, at)} hours old (it should run every 6 hours)` : 'the backup report has no valid time' });
  }
  if (st.status === 'ok' && st.integrity !== 'ok') {
    out.push({ key: 'backup_integrity', severity: 'crit', title: 'The latest backup did not pass the integrity check', detail: `SQLite said: ${String(st.integrity).slice(0, 200)} — do not rely on ${st.file || 'it'}` });
  }
  if (st.status === 'ok' && Number(st.live_bytes) > 0 && Number(st.bytes) < Number(st.live_bytes) * 0.5) {
    out.push({ key: 'backup_small', severity: 'crit', title: 'The latest backup is much smaller than the database', detail: `backup ${Math.round(st.bytes / 1e6)} MB against a ${Math.round(st.live_bytes / 1e6)} MB database — it may be cut short` });
  }
  return out;
}

// Growth scoring (jobs/growthScoring) feeds the RM/league views; if it stops
// running, every "Grow/Degrow" shown is silently yesterday's or older.
function growth({ db, nowMs }) {
  if (!hasTable(db, 'growth_run')) return [];
  const last = db.prepare('SELECT status, started_at, finished_at, error FROM growth_run ORDER BY started_at DESC LIMIT 1').get();
  const lastOk = db.prepare("SELECT MAX(finished_at) AS t FROM growth_run WHERE status = 'completed'").get().t;
  const hasSync = db.prepare('SELECT 1 FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL LIMIT 1').get();
  if (!hasSync) return [];
  if (!lastOk || nowMs - lastOk > 26 * HOUR) {
    return [{
      key: 'growth_stale', severity: 'warn', title: 'Growth scoring has not completed in 26h',
      detail: `${lastOk ? `last success ${ageHours(nowMs, lastOk)}h ago` : 'never succeeded'}${last && last.status === 'failed' ? `; last attempt failed: ${last.error}` : ''}`,
    }];
  }
  return [];
}

// The RM daily plan (jobs/rmPlan) is what RMs open each morning. If growth scoring
// ran today but no plan exists a while later, RMs are looking at an empty or
// yesterday's screen — say so.
function rmPlanToday({ db, nowMs }) {
  if (!hasTable(db, 'rm_plan_run') || !hasTable(db, 'growth_run')) return [];
  const { minutes, date } = istParts(nowMs);
  if (minutes < 11 * 60 + 55) return [];
  const dayStart = istStartOfDayMs(nowMs);
  const grew = db.prepare("SELECT 1 FROM growth_run WHERE status = 'completed' AND started_at >= ? LIMIT 1").get(dayStart);
  if (!grew) return [];
  const ok = db.prepare("SELECT 1 FROM rm_plan_run WHERE status = 'completed' AND plan_date = ? LIMIT 1").get(date);
  if (ok) return [];
  const last = db.prepare('SELECT status, error FROM rm_plan_run ORDER BY started_at DESC LIMIT 1').get();
  return [{ key: 'rm_plan_missing', severity: 'warn', title: "Today's RM plan has not been generated", detail: last && last.status === 'failed' ? `last attempt failed: ${last.error}` : 'growth scoring finished but the plan run has not completed' }];
}

// The commission forecast is what tells the business what it has earned in months SBI has not
// posted yet. If it stops, that estimate quietly goes stale.
function forecastFresh({ db, nowMs }) {
  if (!hasTable(db, 'forecast_run')) return [];
  if (!db.prepare('SELECT 1 FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL LIMIT 1').get()) return [];
  const lastOk = db.prepare("SELECT MAX(finished_at) AS t FROM forecast_run WHERE status = 'completed'").get().t;
  if (!lastOk || nowMs - lastOk > 26 * HOUR) {
    const last = db.prepare('SELECT status, error FROM forecast_run ORDER BY started_at DESC LIMIT 1').get();
    return [{ key: 'forecast_stale', severity: 'warn', title: 'Commission forecast has not completed in 26h', detail: `${lastOk ? `last success ${ageHours(nowMs, lastOk)}h ago` : 'never succeeded'}${last && last.status === 'failed' ? `; last attempt failed: ${last.error}` : ''}` }];
  }
  return [];
}

// The Opportunity Engine feeds the RM call lists (balance-slab uplift, lost rural bonus...). If it
// stops, the plans quietly fall back to earnings and pace alone.
function opportunitiesFresh({ db, nowMs }) {
  if (!hasTable(db, 'opportunity_run')) return [];
  if (!db.prepare('SELECT 1 FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL LIMIT 1').get()) return [];
  const lastOk = db.prepare("SELECT MAX(finished_at) AS t FROM opportunity_run WHERE status = 'completed'").get().t;
  if (!lastOk || nowMs - lastOk > 26 * HOUR) {
    const last = db.prepare('SELECT status, error FROM opportunity_run ORDER BY started_at DESC LIMIT 1').get();
    return [{ key: 'opportunities_stale', severity: 'warn', title: 'Opportunity Engine has not completed in 26h', detail: `${lastOk ? `last success ${ageHours(nowMs, lastOk)}h ago` : 'never succeeded'}${last && last.status === 'failed' ? `; last attempt failed: ${last.error}` : ''}` }];
  }
  return [];
}

// The CSP agents live on context. If the daily context refresh has stopped, or a message went out today with no record against its CSP,
// the agent cards are showing a stale picture.
function agentContext({ db, nowMs }) {
  if (!hasTable(db, 'context_item') || !hasTable(db, 'csp_focus_output')) return [];
  const out = [];
  const { minutes } = istParts(nowMs);
  const dayStart = istStartOfDayMs(nowMs);
  for (const { id: b, name } of db.prepare("SELECT id, name FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all()) {
    if (!db.prepare('SELECT 1 FROM csp_org WHERE business_id = ? LIMIT 1').get(b)) continue;
    const last = db.prepare("SELECT MAX(created_at) AS t FROM context_item WHERE business_id = ? AND created_by = 'signal'").get(b).t;
    if (!last || nowMs - last > 26 * HOUR) {
      out.push({ key: `context_stale:${b}`, severity: 'warn', title: `CSP agent context has not been refreshed in over a day (${name})`, detail: last ? `last refreshed ${new Date(last).toISOString()}` : 'it has never run' });
    }
    if (minutes >= 11 * 60) {
      const missing = db.prepare("SELECT COUNT(*) AS n FROM nudge n WHERE n.business_id = ? AND n.created_at >= ? AND n.status IN ('sent', 'included_in_export') AND NOT EXISTS (SELECT 1 FROM csp_focus_output o WHERE o.nudge_id = n.id)").get(b, dayStart).n;
      if (missing > 0) out.push({ key: `output_unrecorded:${b}`, severity: 'warn', title: `${missing} message${missing === 1 ? '' : 's'} sent today have no record against their CSP agent (${name})`, detail: 'the gateway record failed or was skipped; the hourly backfill will write them' });
    }
  }
  return out;
}

// SBI's rule: inactive CSPs (no activity for over 30 days) must stay under 5% of the BC's CSPs. The numbers are worked out when SBI's directives
// are fed (org/sbi.js, every six hours) and read here, so this check stays cheap. It also warns when that feed has stopped.
function sbiPolicy({ db, nowMs }) {
  if (!hasTable(db, 'context_item')) return [];
  const out = [];
  for (const row of db.prepare("SELECT id, business_id, payload, created_at FROM context_item WHERE kind = 'sbi_directive' AND id = 'sbi:' || business_id || ':inactive'").all()) {
    let p = {};
    try { p = JSON.parse(row.payload) || {}; } catch { p = {}; }
    const name = (db.prepare('SELECT name FROM business WHERE id = ?').get(row.business_id) || {}).name || row.business_id;
    if (nowMs - row.created_at > 26 * HOUR) {
      out.push({ key: `sbi_feed_stale:${row.business_id}`, severity: 'warn', title: `SBI directives have not been refreshed in over a day (${name})`, detail: `last fed ${ageHours(nowMs, row.created_at)}h ago` });
    }
    const live = p.live;
    if (live && p.max_pct !== undefined && live.pct30 > p.max_pct) {
      out.push({ key: `sbi_inactive_over:${row.business_id}`, severity: 'warn', title: `${live.pct30}% of CSPs have had no transaction for over 30 days (${name})`, detail: `${live.over30} of ${live.total} active CSPs by SBI's definition (days since the last transaction in its daily report, to ${live.data_through}); SBI wants inactive CSPs under ${p.max_pct}% every month. ${live.over7} have had none for over 7 days.` });
    }
  }
  return out;
}

// After the daily planner has run (from 11:00 IST), every message made today that is still to go, or has gone, is checked again by the same last gate that runs
// before a send: its target, what is left, and the achieved counts against the goals and against the dashboard database. One that disagrees raises a warning with
// the count and examples, so a wrong message cannot be found only by a person reading it. It reads about a thousand messages, so it runs at most every three hours (the planner changes things once a day).
const accuracyMemo = new WeakMap();
function messageAccuracy({ db, nowMs }) {
  if (!hasTable(db, 'nudge')) return [];
  if (istParts(nowMs).minutes < 11 * 60) return [];
  const memo = accuracyMemo.get(db);
  if (memo && nowMs - memo.at < 3 * 3600_000) return memo.findings;
  const { verifyContent } = require('../../agent/messageVerifier');
  const rows = db.prepare(`SELECT n.id, n.what, n.logic, n.export_shape, n.goal_id, n.micro_entrepreneur_id AS me_id, m.external_ref AS code
                             FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id
                            WHERE n.created_at >= ? AND n.status IN ('planned', 'included_in_export') AND m.deleted_at IS NULL`).all(istStartOfDayMs(nowMs));
  let bad = 0;
  const examples = [];
  const reasons = new Map();
  for (const r of rows) {
    const shape = /^Is mahine ab tak:/.test(r.what || '') ? 'sara_digest' : 'plan'; // by the words, not the tag: E.Y.E.S messages carry a SARA tag too
    let v;
    try { v = verifyContent(db, { me: { id: r.me_id }, goal: r.goal_id ? { id: r.goal_id } : null, content: { shape, text: r.what }, now: nowMs }); } catch { continue; }
    if (v.ok) continue;
    bad += 1;
    for (const p of v.problems) { const k = p.replace(/\d+/g, 'N'); reasons.set(k, (reasons.get(k) || 0) + 1); }
    if (examples.length < 3) examples.push(`${r.code}: ${v.problems[0]}`);
  }
  const findings = bad === 0 ? [] : [{
    key: 'message_accuracy', severity: 'warn',
    title: `${bad} of ${rows.length} messages made today disagree with the dashboard data`,
    detail: `${[...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${n} x ${k}`).join('; ')}. For example ${examples.join(' | ')}. Any not yet sent are held back by the last gate; the planner replaces them at its next run.`,
  }];
  accuracyMemo.set(db, { at: nowMs, findings });
  return findings;
}

// The leader report is checked by reports/reportCheck before it is sent; a held report raises a finding here so it shows on the Watchdog screen.
function leaderReportCheck({ db, nowMs }) {
  if (!hasTable(db, 'report_check')) return [];
  const out = [];
  const since = istStartOfDayMs(nowMs);
  for (const r of db.prepare("SELECT business_id, status, reasons FROM report_check WHERE report = 'leader_daily' AND checked_at >= ? AND checked_at = (SELECT MAX(checked_at) FROM report_check x WHERE x.business_id = report_check.business_id AND x.report = 'leader_daily')").all(since)) {
    if (r.status !== 'held') continue;
    let reasons = [];
    try { reasons = JSON.parse(r.reasons) || []; } catch { reasons = []; }
    const name = (db.prepare('SELECT name FROM business WHERE id = ?').get(r.business_id) || {}).name || r.business_id;
    out.push({ key: `leader_report_held:${r.business_id}`, severity: 'crit', title: `Today's leader report was held: its figures did not pass the check (${name})`, detail: reasons.join(' ').slice(0, 600) });
  }
  return out;
}

const CHECKS = [sheetSyncs, systemJobs, snapshots, sourceSyncFresh, agentContext, sbiPolicy, messageAccuracy, source, accuracy, growth, rmPlanToday, forecastFresh, opportunitiesFresh, whatsappSend, planToday, emailSend, loginDayCalls, backups, leaderReportCheck];

module.exports = { CHECKS, sheetSyncs, systemJobs, snapshots, sourceSyncFresh, agentContext, sbiPolicy, messageAccuracy, source, accuracy, growth, rmPlanToday, forecastFresh, opportunitiesFresh, whatsappSend, planToday, emailSend, loginDayCalls, backups, leaderReportCheck, istParts, istStartOfDayMs };
