'use strict';

// Schedule: ONE list of everything TARA does on its own, with the time it happens (India time), where it runs, whether it is on,
// and when it last ran.  GET /api/v1/schedule      (operator: everything; business admin: their own business's syncs and rules)
//
// Where the facts come from — nothing here is typed in by hand except the plain-language names:
//   * sheet syncs and your own automation rules: their own saved settings (stored in UTC, shown in IST)
//   * the daily jobs inside TARA (planning, forecast, scoring ...): the same times the scheduler itself uses
//   * the system jobs (daily partner check, performance review ...): their saved schedule rows
//   * the rack senders and the backup: the rack's cron lines, which backup.sh saves to ops_feed/rack_schedule.txt after every run
//     (if that file is not there yet, the list built in below is used and says so)

const fs = require('node:fs');

const BASE_PATH = '/api/v1/schedule';
const IST_MIN = 330; // India time is UTC + 5:30
const DAY_MIN = 1440;
const RACK_FILE = process.env.RACK_SCHEDULE_PATH || '/app/data/ops_feed/rack_schedule.txt';
const BACKUP_STATUS = process.env.BACKUP_STATUS_PATH || '/app/data/ops_feed/backup_status.json';
const SOURCE_DB = process.env.OPS_SOURCE_DB || '/app/data/ops_feed/csp_data.db';

const err = (status, code, message) => ({ status, body: { error: { code, message } } });

// ---------------------------------------------------------------- time helpers
const hhmmToMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const utcToIstMin = (utcMin) => (utcMin + IST_MIN) % DAY_MIN;
const fmt = (min) => { const h = Math.floor(min / 60) % 24; const m = min % 60; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const istMinutesNow = (nowMs) => Math.floor(((nowMs + IST_MIN * 60000) % (DAY_MIN * 60000)) / 60000);

// ---------------------------------------------------------------- cron lines (the rack)
function expand(field, lo, hi) {
  const out = new Set();
  for (const part of String(field).split(',')) {
    const [range, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    let a = lo;
    let b = hi;
    if (range !== '*') {
      const [x, y] = range.split('-');
      a = Number(x);
      b = y === undefined ? (stepStr ? hi : a) : Number(y);
    }
    if (![a, b, step].every(Number.isFinite) || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return [...out].sort((p, q) => p - q);
}

// "10 11 * * *  command" -> { minutes:[10], hours:[11], daily:true, command }  (null for anything this does not understand)
function parseCronLine(line) {
  const t = line.trim();
  if (!t || t.startsWith('#') || t.startsWith('@')) return null;
  const parts = t.split(/\s+/);
  if (parts.length < 6) return null;
  const [mi, ho, dom, mon, dow] = parts;
  const minutes = expand(mi, 0, 59);
  const hours = expand(ho, 0, 23);
  if (!minutes || !hours) return null;
  return { minutes, hours, everyDay: dom === '*' && mon === '*' && dow === '*', command: parts.slice(5).join(' ') };
}

// -> { type:'daily', times:[istMinutes...] } | { type:'every', minutes, from, to } ; times are India time
function cronToSchedule(c) {
  const slots = [];
  for (const h of c.hours) for (const m of c.minutes) slots.push(utcFromLocalCron(h * 60 + m));
  slots.sort((a, b) => a - b);
  if (slots.length <= 8) return { type: 'daily', times: slots };
  // many runs a day: describe as "every N minutes between ..."
  const step = c.minutes.length > 1 ? c.minutes[1] - c.minutes[0] : 60;
  const first = slots[0];
  const last = slots[slots.length - 1];
  return { type: 'every', minutes: step, from: first, to: last };
}
// The rack's own clock is India time, so its cron times are already IST.
const utcFromLocalCron = (min) => min;

function describe(sched) {
  if (sched.type === 'manual') return 'Only when you press Run';
  if (sched.type === 'every') {
    const whole = sched.from === 0 && sched.to >= DAY_MIN - sched.minutes;
    return `Every ${sched.minutes === 60 ? 'hour' : `${sched.minutes} minutes`}${whole ? ', all day' : `, ${fmt(sched.from)} to ${fmt(sched.to)}`}`;
  }
  if (sched.type === 'weekly') return `Every ${DAY_NAMES[sched.day]} at ${fmt(sched.minute)}`;
  return `Every day at ${sched.times.map(fmt).join(', ')}`;
}
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** a weekly job given in UTC (day 0 = Sunday, minutes into the day) -> the same moment in India time: { type:'weekly', day, minute } */
function weeklyIst(utcDay, utcMin) {
  const total = utcDay * DAY_MIN + utcMin + IST_MIN;
  const w = ((total % (7 * DAY_MIN)) + 7 * DAY_MIN) % (7 * DAY_MIN);
  return { type: 'weekly', day: Math.floor(w / DAY_MIN), minute: w % DAY_MIN };
}

// minutes-from-now until the next run, and the run's time as epoch ms
function nextRun(sched, nowMs) {
  if (sched.type === 'manual') return null;
  if (sched.type === 'weekly') {
    const DAY_MS = DAY_MIN * 60000;
    const week = 7 * DAY_MS;
    const d = Math.floor(nowMs / DAY_MS);
    const weekStart = (d - ((d + 4) % 7)) * DAY_MS; // 1 Jan 1970 was a Thursday, so (d + 4) % 7 is the weekday (0 = Sunday) of day d, UTC
    let t = weekStart + (sched.day * DAY_MIN + sched.minute - IST_MIN) * 60000;
    while (t <= nowMs) t += week;
    while (t - week > nowMs) t -= week;
    return t;
  }
  const nowMin = istMinutesNow(nowMs);
  const secondsIntoMinute = Math.floor(nowMs / 1000) % 60;
  let waitMin = null;
  if (sched.type === 'daily') {
    for (const t of [...sched.times, ...sched.times.map((x) => x + DAY_MIN)]) if (t > nowMin) { waitMin = t - nowMin; break; }
  } else {
    for (let day = 0; day < 2 && waitMin === null; day += 1) {
      for (let t = sched.from; t <= sched.to; t += sched.minutes) {
        if (t + day * DAY_MIN > nowMin) { waitMin = t + day * DAY_MIN - nowMin; break; }
      }
    }
  }
  return waitMin === null ? null : nowMs + waitMin * 60000 - secondsIntoMinute * 1000;
}

// ---------------------------------------------------------------- what each rack command is, in plain words
const RACK_KINDS = [
  { match: /daily_whatsapp_send/, key: 'rack_whatsapp', kind: 'whatsapp', what: 'Send today\'s WhatsApp messages to the partners', link: '/messages', last: 'whatsapp' },
  { match: /daily_email_send/, key: 'rack_email', kind: 'email', what: 'Send today\'s emails to the partners (the second run retries any that Gmail refused)', link: '/messages', last: 'email' },
  { match: /email_sender\.py/, key: 'rack_invites', kind: 'email', what: 'Send Workspace invitation emails as soon as they are queued', link: '/workspace', last: 'invites' },
  { match: /voxbot_login_day_send/, key: 'rack_calls', kind: 'call', what: 'Place Login Day phone calls (only when a circle has its call day)', link: '/login-day', last: 'calls' },
  { match: /backup\.sh/, key: 'rack_backup', kind: 'backup', what: 'Back up the database (checked for damage each time)', link: '/settings', last: 'backup' },
  { match: /mirror_csp_data/, key: 'rack_mirror', kind: 'sync', what: 'Copy the latest CSP data from the rack\'s daily reports into TARA', link: '/dashboard', last: 'mirror' },
];

// used until the rack has written its own cron lines for the first time
const BUILT_IN_RACK = [
  '10 11 * * * daily_whatsapp_send.py', '20 11 * * * daily_email_send.py', '0 12 * * * daily_email_send.py', '*/5 * * * * email_sender.py',
  '*/5 9-18 * * * voxbot_login_day_send.py', '0 2,8,14,20 * * * backup.sh', '*/10 * * * * mirror_csp_data.py',
].join('\n');

// ---------------------------------------------------------------- the daily jobs inside TARA (times in UTC, like their schedulers)
const FIXED = [
  { key: 'source_sync', env: 'SOURCE_SYNC_TIME_UTC', def: '04:20', kind: 'sync', what: 'Copy everything from the daily SBI database into TARA, check it against SBI’s official report, and make the partner list agree', table: 'source_sync_run', link: '/settings' },
  { key: 'sheet_snapshot', env: 'SHEET_SNAPSHOT_TIME_UTC', def: '03:30', every: 60, until: '14:30', kind: 'sync', what: 'Copy the whole Calling Sheet (contacts, hierarchy, who was called) into TARA, every hour from 9 am to 8 pm', table: 'csp_sheet_snapshot_run', link: '/entities' },
  { key: 'growth', env: 'GROWTH_SCORING_TIME_UTC', def: '06:05', kind: 'plan', what: 'Score every partner: growing or slipping', table: 'growth_run', link: '/growth' },
  { key: 'opportunities', env: 'OPPORTUNITIES_TIME_UTC', def: '06:07', kind: 'plan', what: 'Work out the biggest ways to earn more, and what each is worth', table: 'opportunity_run', link: '/rm-plan' },
  { key: 'rm_plan', env: 'RM_PLAN_TIME_UTC', def: '06:10', kind: 'plan', what: 'Prepare each RM\'s call list for the day', table: 'rm_plan_run', link: '/rm-plan' },
  { key: 'forecast', env: 'COMMISSION_FORECAST_TIME_UTC', def: '06:20', kind: 'plan', what: 'Update the month\'s commission forecast', table: 'forecast_run', link: '/dashboard?view=today' },
  { key: 'area_watch', env: 'AREA_WATCH_TIME_UTC', def: '03:00', kind: 'check', what: 'Area watch: the weather where the CSPs are, and SBI strike or outage news found by searching the web', table: 'area_watch_run', link: '/agents' },
  { key: 'agent_eval', env: 'AGENT_EVAL_TIME_UTC', def: '06:30', kind: 'plan', what: 'Check how well the agents\' messages worked', table: 'agent_eval_run', link: '/agents' },
];
const SYSTEM_JOBS = {
  agentSweep: { kind: 'plan', what: 'Daily partner check: decide each partner\'s next message and follow up with anyone gone quiet (this also runs E.Y.E.S check-ins, Eric\'s rural commission reminders and SARA\'s scheme digest)', link: '/jobs' },
  insights: { kind: 'plan', what: 'Performance review: see how each partner\'s products are doing and what to focus on', link: '/jobs' },
};

const tableHas = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));
const maxOf = (db, sql, ...p) => { try { const r = db.prepare(sql).get(...p); return r && r.t ? Number(r.t) : null; } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

function build(db, { nowMs = Date.now(), businessId = null, rackText, rackFile = RACK_FILE, backupStatusPath = BACKUP_STATUS, sourceDbPath = SOURCE_DB } = {}) {
  const items = [];
  const add = (o) => {
    const sched = o.schedule;
    items.push({ ...o, when_text: describe(sched), next_run_at: o.enabled === false ? null : nextRun(sched, nowMs), first_minute: sched.type === 'daily' ? sched.times[0] : sched.type === 'every' ? sched.from : sched.type === 'weekly' ? sched.minute : 9999 });
  };

  // ---- sheet syncs (their own saved schedule; business scoped) ----
  if (tableHas(db, 'sheet_sync')) {
    const rows = db.prepare(`SELECT s.name, s.enabled, s.cadence, s.time_of_day, s.last_run_started_at, b.name AS business FROM sheet_sync s JOIN business b ON b.id = s.business_id WHERE s.deleted_at IS NULL ${businessId ? 'AND s.business_id = ?' : ''} ORDER BY s.time_of_day, s.name`).all(...(businessId ? [businessId] : []));
    for (const r of rows) {
      const min = hhmmToMin(r.time_of_day);
      const schedule = r.cadence === 'manual' || (r.cadence === 'daily' && min === null) ? { type: 'manual' } : r.cadence === 'hourly' ? { type: 'every', minutes: 60, from: 0, to: DAY_MIN - 60 } : { type: 'daily', times: [utcToIstMin(min)] };
      add({ key: `sync:${r.name}`, kind: 'sync', what: `Sync "${r.name}" from the Google Sheet`, where: 'TARA', business: r.business, schedule, enabled: Boolean(r.enabled) && r.cadence !== 'manual', last_run_at: r.last_run_started_at || null, link: '/entities' });
    }
  }

  // ---- the fixed daily jobs ----
  for (const f of FIXED) {
    const min = hhmmToMin(process.env[f.env] || f.def);
    const last = tableHas(db, f.table) ? maxOf(db, `SELECT MAX(COALESCE(finished_at, started_at)) AS t FROM ${f.table}${businessId ? ' WHERE business_id = ?' : ''}`, ...(businessId ? [businessId] : [])) : null;
    const schedule = f.every ? { type: 'every', minutes: f.every, from: utcToIstMin(min), to: utcToIstMin(hhmmToMin(f.until)) } : { type: 'daily', times: [utcToIstMin(min)] };
    add({ key: f.key, kind: f.kind, what: f.what, where: 'TARA', schedule, enabled: true, last_run_at: last, link: f.link });
  }

  // ---- the weekly tidy-up of old agent history ----
  {
    const retention = require('../retention/scheduler');
    const [h, m] = retention.TIME_OF_DAY_UTC.split(':').map(Number);
    add({ key: 'retention', kind: 'check', what: 'Tidy up old agent history: plan versions nothing uses and expired daily snapshots', where: 'TARA', schedule: weeklyIst(retention.DAY_UTC, h * 60 + m), enabled: true,
      last_run_at: tableHas(db, 'retention_run') ? maxOf(db, `SELECT MAX(COALESCE(finished_at, started_at)) AS t FROM retention_run${businessId ? ' WHERE business_id = ?' : ''}`, ...(businessId ? [businessId] : [])) : null, link: '/agents' });
  }

  // ---- system jobs (saved schedule rows) ----
  if (tableHas(db, 'job_schedule_state')) {
    for (const r of db.prepare('SELECT * FROM job_schedule_state').all()) {
      const info = SYSTEM_JOBS[r.job_name];
      if (!info) continue;
      const min = hhmmToMin(r.time_of_day);
      const manual = r.cadence === 'manual' || min === null;
      add({ key: `job:${r.job_name}`, kind: info.kind, what: info.what, where: 'TARA', schedule: manual ? { type: 'manual' } : { type: 'daily', times: [utcToIstMin(min)] }, enabled: Boolean(r.enabled) && !manual, last_run_at: r.last_run_started_at > 0 ? r.last_run_started_at : null, link: info.link, editable: true });
    }
  }

  // ---- the watchdog: a check every few minutes ----
  const tick = Math.max(1, Math.round((Number(process.env.OPS_WATCHDOG_TICK_MS) || 5 * 60000) / 60000));
  add({ key: 'watchdog', kind: 'check', what: 'Check that everything on this page really ran, and raise a problem if not', where: 'TARA', schedule: { type: 'every', minutes: tick, from: 0, to: DAY_MIN - tick }, enabled: true, last_run_at: tableHas(db, 'ops_watchdog_run') ? maxOf(db, 'SELECT MAX(COALESCE(finished_at, started_at)) AS t FROM ops_watchdog_run') : null, link: '/watchdog' });

  // ---- your own automation rules ----
  if (tableHas(db, 'job')) {
    const rows = db.prepare(`SELECT j.name, j.enabled, j.cadence, j.time_of_day, j.last_run_started_at, b.name AS business FROM job j JOIN business b ON b.id = j.business_id WHERE j.deleted_at IS NULL ${businessId ? 'AND j.business_id = ?' : ''}`).all(...(businessId ? [businessId] : []));
    for (const r of rows) {
      const min = hhmmToMin(r.time_of_day);
      const schedule = r.cadence === 'manual' || (r.cadence === 'daily' && min === null) ? { type: 'manual' } : r.cadence === 'hourly' ? { type: 'every', minutes: 60, from: 0, to: DAY_MIN - 60 } : { type: 'daily', times: [utcToIstMin(min)] };
      add({ key: `rule:${r.name}`, kind: 'plan', what: `Your rule: ${r.name}`, where: 'TARA', business: r.business, schedule, enabled: Boolean(r.enabled) && r.cadence !== 'manual', last_run_at: r.last_run_started_at || null, link: '/jobs' });
    }
  }

  // ---- the rack: senders, mirror, backup (from its own cron lines) ----
  let text = rackText;
  let source = 'rack';
  if (text === undefined) { try { text = fs.readFileSync(rackFile, 'utf8'); } catch { text = null; } }
  if (!text || !text.trim()) { text = BUILT_IN_RACK; source = 'built-in'; }
  const lastBy = {
    whatsapp: tableHas(db, 'external_send_run') ? maxOf(db, "SELECT MAX(started_at) AS t FROM external_send_run WHERE channel = 'whatsapp'") : null,
    email: tableHas(db, 'external_send_run') ? maxOf(db, "SELECT MAX(started_at) AS t FROM external_send_run WHERE channel = 'email'") : null,
    invites: tableHas(db, 'workspace_invite_email') ? maxOf(db, 'SELECT MAX(COALESCE(finished_at, claimed_at)) AS t FROM workspace_invite_email') : null,
    calls: tableHas(db, 'campaign_call') ? maxOf(db, 'SELECT MAX(handed_at) AS t FROM campaign_call') : null,
    backup: (() => { const b = readJson(backupStatusPath); const t = b && Date.parse(b.at); return Number.isFinite(t) ? t : null; })(),
    mirror: (() => { try { return fs.statSync(sourceDbPath).mtimeMs; } catch { return null; } })(),
  };
  const seen = new Set();
  for (const line of text.split('\n')) {
    const c = parseCronLine(line);
    if (!c) continue;
    const kind = RACK_KINDS.find((k) => k.match.test(c.command));
    if (!kind) continue;
    // two lines for the same job (e.g. 02:00 and the extra backup lines) become one row with all its times
    const sched = cronToSchedule(c);
    const prev = items.find((i) => i.key === kind.key);
    if (prev && sched.type === 'daily' && prev.schedule.type === 'daily') {
      prev.schedule.times = [...new Set([...prev.schedule.times, ...sched.times])].sort((a, b) => a - b);
      prev.when_text = describe(prev.schedule);
      prev.next_run_at = nextRun(prev.schedule, nowMs);
      prev.first_minute = prev.schedule.times[0];
      continue;
    }
    if (seen.has(kind.key)) continue;
    seen.add(kind.key);
    add({ key: kind.key, kind: kind.kind, what: kind.what, where: 'Rack server', schedule: sched, enabled: true, last_run_at: lastBy[kind.last] || null, link: kind.link });
  }

  items.sort((a, b) => a.first_minute - b.first_minute || a.what.localeCompare(b.what));
  const upcoming = items.filter((i) => i.next_run_at && i.schedule.type === 'daily').sort((a, b) => a.next_run_at - b.next_run_at).slice(0, 4).map((i) => ({ key: i.key, what: i.what, kind: i.kind, at: i.next_run_at }));
  return { timezone: 'India time (IST)', now: nowMs, source: { rack: source }, upcoming, items: items.map(({ first_minute, ...rest }) => ({ ...rest, times: rest.schedule.type === 'daily' ? rest.schedule.times.map(hhmm) : [] })) };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role === 'operator') return { status: 200, body: build(ctx.db, { nowMs: ctx.now, businessId: query.businessId || null, ...(ctx.opts || {}) }) };
  if (a.role === 'business_admin') return { status: 200, body: build(ctx.db, { nowMs: ctx.now, businessId: a.businessId, ...(ctx.opts || {}) }) };
  return err(403, 'forbidden', 'The schedule is for operators and business admins.');
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth, now: Date.now() }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, build, route, createHandler, parseCronLine, cronToSchedule, describe, nextRun, expand, utcToIstMin };
