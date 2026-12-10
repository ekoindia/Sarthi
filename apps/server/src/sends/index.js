'use strict';

// What was really sent, per day. ONE place, so every screen (Today, This week, Usage, Agents) says the same thing.
//
// WhatsApp and email now leave through the rack senders, which report each run (external_send_run: how many were handed over, how many
// really went, how many failed). TARA marks those messages 'included_in_export' — "handed to the sender" — never 'sent', so counting
// nudges with status 'sent' finds nothing. The sender's own report is the truth:
//   * for a day and channel there can be several runs (the daily email has a second run that retries what Gmail refused) — the LAST
//     run of the day holds the day's total, because it counts everything already sent plus what it added.
//   * SARA's scheme digest and the other agents' messages are logged in their own tables and added on top.
//   * messages the old built-in sender really sent (nudge status 'sent', before the senders moved to the rack) are added too.

const IST = 5.5 * 3600e3;
const istDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const dayStartMs = (date) => Date.parse(`${date}T00:00:00Z`) - IST;

const has = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));

// -> { 'YYYY-MM-DD': { whatsapp, email, failed } } for fromDate..toDate inclusive (India dates)
function sentByDay(db, businessId, fromDate, toDate) {
  const out = {};
  const day = (d) => (out[d] ||= { whatsapp: 0, email: 0, failed: 0 });
  const from = dayStartMs(fromDate);
  const to = dayStartMs(toDate) + 86400e3;

  if (has(db, 'external_send_run')) {
    const latest = new Map();
    for (const r of db.prepare("SELECT run_date, channel, sent, failed FROM external_send_run WHERE business_id = ? AND run_date BETWEEN ? AND ? AND channel IN ('whatsapp','email') ORDER BY started_at ASC").all(businessId, fromDate, toDate)) {
      latest.set(`${r.run_date}|${r.channel}`, r); // a later run replaces an earlier one
    }
    for (const [key, r] of latest) {
      const [d, ch] = key.split('|');
      day(d)[ch] += Number(r.sent) || 0;
      day(d).failed += Number(r.failed) || 0;
    }
  }
  // The scheme digest (SARA) and the other agents' messages are WhatsApp/email messages handed to the SAME senders, so a day that has a sender
  // report already includes them (993 WhatsApp = 555 progress messages + 438 scheme digests). They are added only for a day with no report.
  const reported = (d, ch) => has(db, 'external_send_run') && Boolean(db.prepare('SELECT 1 FROM external_send_run WHERE business_id = ? AND run_date = ? AND channel = ? LIMIT 1').get(businessId, d, ch));
  if (has(db, 'csp_focus_digest_action')) {
    for (const r of db.prepare("SELECT day_key AS d, COUNT(*) AS n FROM csp_focus_digest_action WHERE business_id = ? AND action = 'messaged' AND day_key BETWEEN ? AND ? GROUP BY day_key").all(businessId, fromDate, toDate)) {
      if (!reported(r.d, 'whatsapp')) day(r.d).whatsapp += r.n;
    }
  }
  const byCreated = (table) => {
    if (!has(db, table)) return;
    for (const r of db.prepare(`SELECT date((created_at + ?) / 1000, 'unixepoch') AS d, COUNT(*) AS n FROM ${table} WHERE business_id = ? AND action = 'messaged' AND created_at >= ? AND created_at < ? GROUP BY d`).all(IST, businessId, from, to)) {
      if (!reported(r.d, 'email')) day(r.d).email += r.n;
    }
  };
  byCreated('csp_rural_commission_action');
  byCreated('csp_inactivity_action');
  byCreated('csp_inactivity_escalation');
  // what the old built-in sender really sent
  for (const r of db.prepare("SELECT date((sent_at + ?) / 1000, 'unixepoch') AS d, channel, COUNT(*) AS n FROM nudge WHERE business_id = ? AND status = 'sent' AND sent_at >= ? AND sent_at < ? GROUP BY d, channel").all(IST, businessId, from, to)) {
    day(r.d)[r.channel === 'email' ? 'email' : 'whatsapp'] += r.n;
  }
  return out;
}

// today's picture: what went out, what failed, what is still waiting for the next run
function today(db, businessId, nowMs = Date.now()) {
  const date = istDate(nowMs);
  const d = sentByDay(db, businessId, date, date)[date] || { whatsapp: 0, email: 0, failed: 0 };
  // still waiting for a run — not counting a second email for a partner who was already emailed today (that one is never sent)
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM nudge n WHERE n.business_id = ? AND n.scheduled_for = ? AND n.status = 'planned'
      AND NOT (n.channel = 'email' AND EXISTS (SELECT 1 FROM nudge x WHERE x.micro_entrepreneur_id = n.micro_entrepreneur_id AND x.channel = 'email' AND x.scheduled_for = n.scheduled_for AND x.status = 'included_in_export'))`).get(businessId, date).n;
  return { date, whatsapp: d.whatsapp, email: d.email, failed: d.failed, total: d.whatsapp + d.email, waiting };
}

module.exports = { sentByDay, today, istDate, dayStartMs };
