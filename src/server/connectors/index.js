'use strict';

// /api/v1/connectors?area=messages|calls[&businessId=] — the outside services TARA hands work to, and whether each is healthy:
//   messages: the WhatsApp sender, the email sender, the Workspace invitation emails (all run on the rack, report back to TARA)
//   calls:    the Voxbot voice-AI calling platform
// Everything here is READ from what those services have already reported (external_send_run, workspace_invite_email, login_day_call).
// No credential, token or key is read or returned. Changing a connector is done by asking the Workspace, not on this screen.

const schedule = require('../schedule');

const BASE_PATH = '/api/v1/connectors';
const DAY = 86400e3;
const IST = 5.5 * 3600e3;
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const istDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);

const has = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));
const one = (db, sql, ...args) => { try { return db.prepare(sql).get(...args) || null; } catch { return null; } };

const STATUS_TEXT = {
  healthy: 'Working',
  warning: 'Needs a look',
  problem: 'Not working',
  idle: 'Not used lately',
};

// a rack sender (WhatsApp or email): judged by the runs it has reported
function sender(db, { channel, name, icon, what, key, businessId, nowMs, whenText }) {
  const biz = businessId ? ' AND business_id = ?' : '';
  const args = businessId ? [channel, businessId] : [channel];
  const today = istDate(nowMs);
  const last = has(db, 'external_send_run')
    ? one(db, `SELECT status, claimed, sent, failed, run_date, started_at, finished_at, detail FROM external_send_run WHERE channel = ?${biz} ORDER BY started_at DESC LIMIT 1`, ...args)
    : null;
  const week = has(db, 'external_send_run')
    ? one(db, `SELECT COUNT(*) AS runs, COALESCE(SUM(sent),0) AS sent, COALESCE(SUM(failed),0) AS failed FROM external_send_run WHERE channel = ?${biz} AND started_at >= ?`, ...args, nowMs - 7 * DAY)
    : null;
  // the last run of the day holds the day's total (later runs include what was already sent)
  const day = has(db, 'external_send_run')
    ? one(db, `SELECT sent, failed, claimed FROM external_send_run WHERE channel = ?${biz} AND run_date = ? ORDER BY started_at DESC LIMIT 1`, ...args, today)
    : null;

  let status = 'idle';
  let why = 'No run has been reported in the last 7 days.';
  if (last && nowMs - last.started_at <= 7 * DAY) {
    const age = nowMs - last.started_at;
    const failRate = last.sent + last.failed > 0 ? last.failed / (last.sent + last.failed) : 0;
    if (last.status === 'aborted') { status = 'problem'; why = 'The last run stopped before it finished.'; }
    else if (age > 30 * 3600e3) { status = 'warning'; why = 'It has not run for more than a day.'; }
    else if (failRate > 0.1) { status = 'warning'; why = `${last.failed} of ${last.sent + last.failed} in the last run failed.`; }
    else { status = 'healthy'; why = 'The last run finished normally.'; }
  }
  return {
    key, area: 'messages', name, icon, channel, what, where: 'Rack sender', status, status_text: STATUS_TEXT[status], why,
    runs_at: whenText || null,
    last_run_at: last ? last.started_at : null,
    last_run: last ? { status: last.status, claimed: last.claimed, sent: last.sent, failed: last.failed } : null,
    today: day ? { sent: day.sent || 0, failed: day.failed || 0 } : { sent: 0, failed: 0 },
    week: { runs: week ? week.runs : 0, sent: week ? week.sent : 0, failed: week ? week.failed : 0 },
    link: '/messages',
    link_label: 'See every message',
  };
}

function inviteEmails(db, { nowMs, whenText }) {
  const t = has(db, 'workspace_invite_email');
  const row = t ? one(db, "SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent, MAX(COALESCE(finished_at, claimed_at, created_at)) AS last_at FROM workspace_invite_email WHERE created_at >= ?", nowMs - 30 * DAY) : null;
  const oldPending = t ? one(db, "SELECT COUNT(*) AS n FROM workspace_invite_email WHERE status = 'pending' AND created_at < ?", nowMs - 15 * 60e3) : null;
  let status = 'idle';
  let why = 'No Workspace invitation emails in the last 30 days.';
  if (row && row.n > 0) {
    if (oldPending && oldPending.n > 0) { status = 'warning'; why = `${oldPending.n} invitation(s) have been waiting more than 15 minutes.`; }
    else if (row.failed > 0) { status = 'warning'; why = `${row.failed} invitation(s) failed.`; }
    else { status = 'healthy'; why = 'Invitations are going out within a few minutes.'; }
  }
  return {
    key: 'invites', area: 'messages', name: 'Workspace invitation emails', icon: '📨', channel: 'email', what: 'Sends the email when someone is invited to a Workspace conversation. It goes out within a few minutes.', where: 'Rack sender',
    status, status_text: STATUS_TEXT[status], why, runs_at: whenText || null, last_run_at: row ? row.last_at : null,
    last_run: null, today: { sent: 0, failed: 0 }, week: { runs: row ? row.n : 0, sent: row ? row.sent || 0 : 0, failed: row ? row.failed || 0 : 0 },
    link: '/workspace', link_label: 'Open the Workspace',
  };
}

function voxbot(db, { businessId, nowMs, whenText }) {
  const biz = businessId ? ' AND business_id = ?' : '';
  const a = businessId ? [businessId] : [];
  const t = has(db, 'campaign_call');
  const stat = t ? one(db, `SELECT COUNT(*) AS n, SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status IN ('planned','claimed') THEN 1 ELSE 0 END) AS waiting, MAX(handed_at) AS last_handed, MAX(result_at) AS last_result FROM campaign_call WHERE planned_at >= ?${biz}`, nowMs - 30 * DAY, ...a) : null;
  const recentFail = t ? one(db, `SELECT detail FROM campaign_call WHERE status = 'failed'${biz} ORDER BY COALESCE(handed_at, claimed_at, planned_at) DESC LIMIT 1`, ...a) : null;
  const todayStart = Date.parse(`${istDate(nowMs)}T00:00:00Z`) - IST;
  const today = t ? one(db, `SELECT SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed FROM campaign_call WHERE COALESCE(handed_at, claimed_at, planned_at) >= ?${biz}`, todayStart, ...a) : null;
  const stuck = t ? one(db, `SELECT COUNT(*) AS n FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id WHERE c.status IN ('planned','claimed') AND d.date <= ? AND d.call_status IN ('scheduled','calling') AND c.planned_at < ?${biz.replace('business_id', 'c.business_id')}`, istDate(nowMs), nowMs - 30 * 60e3, ...a) : null;

  let status = 'idle';
  let why = 'No Login Day calls in the last 30 days.';
  if (stat && stat.n > 0) {
    if (stuck && stuck.n > 0) { status = 'warning'; why = `${stuck.n} call(s) are due but the sender has not picked them up (it works between 9 am and 7 pm).`; }
    else if (today && today.failed > 0 && !(today.queued > 0)) { status = 'problem'; why = recentFail && recentFail.detail ? `Calls are being refused: ${String(recentFail.detail).slice(0, 120)}` : 'Today\'s calls are being refused.'; }
    else if (today && today.failed > 0) { status = 'warning'; why = `${today.failed} call(s) today were refused.`; }
    else { status = 'healthy'; why = 'Calls are being handed to the voice AI normally.'; }
  }
  return {
    key: 'voxbot', area: 'calls', name: 'Voxbot — AI calling', icon: '🤖', channel: 'call', what: 'Places the Login Day phone calls with a voice AI and reports back how each call went. Calls only go between 9 am and 7 pm.', where: 'Voxbot + rack sender',
    status, status_text: STATUS_TEXT[status], why, runs_at: whenText || null,
    last_run_at: stat ? stat.last_handed || null : null, last_run: null,
    today: { sent: today ? today.queued || 0 : 0, failed: today ? today.failed || 0 : 0 },
    week: { runs: stat ? stat.n : 0, sent: stat ? stat.queued || 0 : 0, failed: stat ? stat.failed || 0 : 0 },
    extra: { waiting: stat ? stat.waiting || 0 : 0, last_result_at: stat ? stat.last_result || null : null },
    link: '/login-day', link_label: 'Open Login Day',
  };
}

function build(db, { area = 'messages', businessId = null, nowMs = Date.now(), scheduleOpts = {} } = {}) {
  let whenBy = {};
  try {
    const sc = schedule.build(db, { nowMs, businessId, ...scheduleOpts });
    whenBy = Object.fromEntries(sc.items.map((i) => [i.key, i.when_text]));
  } catch { /* the schedule is a nicety here; the connector still reports */ }
  if (area === 'calls') return { area, connectors: [voxbot(db, { businessId, nowMs, whenText: whenBy.rack_calls })] };
  return {
    area: 'messages',
    connectors: [
      sender(db, { key: 'whatsapp', channel: 'whatsapp', name: 'WhatsApp sender', icon: '💬', what: 'Sends the daily WhatsApp messages to partners through the WhatsApp Business connector, and reports how many went out and how many failed.', businessId, nowMs, whenText: whenBy.rack_whatsapp }),
      sender(db, { key: 'email', channel: 'email', name: 'Email sender', icon: '✉️', what: 'Sends the daily emails to partners, and a second run retries any that Gmail refused. It reports every run back.', businessId, nowMs, whenText: whenBy.rack_email }),
      inviteEmails(db, { nowMs, whenText: whenBy.rack_invites }),
    ],
  };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role !== 'operator' && a.role !== 'business_admin') return err(403, 'forbidden', 'Connectors are for operators and business admins.');
  const area = query.area === 'calls' ? 'calls' : 'messages';
  // a business admin only ever sees their own business; an operator may name one (or leave it out for all)
  const businessId = a.role === 'operator' ? query.businessId || null : a.businessId;
  return { status: 200, body: build(ctx.db, { area, businessId, nowMs: ctx.now, scheduleOpts: ctx.opts || {} }) };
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

module.exports = { BASE_PATH, build, route, createHandler };
