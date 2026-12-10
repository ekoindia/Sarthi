'use strict';

// The owner's briefing: what the agents did in the last 24 hours, what they found, what is stuck, what they cannot do yet, and the biggest ways to grow.
// Everything is counted from TARA's own tables (nothing is invented) and every section says plainly when there is nothing to report.
// Each query is isolated: one missing table must never blank the whole briefing.

const DAY = 86400e3;
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

function build(db, businessId, nowMs = Date.now()) {
  const since = nowMs - DAY;
  const today = istDate(nowMs);
  const did = [];
  const stuck = [];

  // A plan replaced by a newer one before it was sent is not a failed send: it is counted as 'replaced', not 'send failed'.
  const nudges = safe(() => db.prepare("SELECT CASE WHEN status = 'send_failed' AND send_error LIKE 'plan superseded%' THEN 'replaced' ELSE status END AS status, COUNT(*) AS n FROM nudge WHERE business_id = ? AND created_at >= ? GROUP BY 1").all(businessId, since), []);
  const nudgeN = Object.fromEntries(nudges.map((r) => [r.status, r.n]));
  const nudgeTotal = nudges.reduce((s, r) => s + r.n, 0);
  if (nudgeTotal) did.push({ agent: 'Nudger', text: `Prepared ${nudgeTotal} messages to CSPs (${Object.entries(nudgeN).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ')}).` });
  if (nudgeN.send_failed) stuck.push({ agent: 'Nudger', text: `${nudgeN.send_failed} messages failed to send. Open the failed list and see why.` });

  const alerts = safe(() => db.prepare("SELECT audience, status, COUNT(*) AS n FROM staff_alert WHERE business_id = ? AND created_at >= ? GROUP BY audience, status").all(businessId, since), []);
  const aTot = alerts.reduce((s, r) => s + r.n, 0);
  if (aTot) did.push({ agent: 'E.Y.E.S', text: `Raised ${aTot} alerts about quiet CSPs to DCs and RMs (${alerts.map((r) => `${r.n} ${r.audience.toUpperCase()} ${r.status.replace('_', ' ')}`).join(', ')}).` });
  const queuedOld = safe(() => db.prepare("SELECT COUNT(*) AS n FROM staff_alert WHERE business_id = ? AND status = 'queued' AND created_at < ?").get(businessId, nowMs - 6 * 3600e3).n, 0);
  if (queuedOld) stuck.push({ agent: 'E.Y.E.S', text: `${queuedOld} DC/RM alerts have waited over 6 hours and not been sent. The WhatsApp message may still be waiting for Meta's approval.` });

  const rm = safe(() => db.prepare("SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? GROUP BY status").all(businessId, istDate(nowMs - DAY)), []);
  const rmTot = rm.reduce((s, r) => s + r.n, 0);
  if (rmTot) {
    const open = (rm.find((r) => r.status === 'open') || { n: 0 }).n;
    did.push({ agent: 'RM planner', text: `Yesterday's RM call list had ${rmTot} calls; ${rmTot - open} were marked, ${open} left unmarked.` });
    if (open > rmTot * 0.5) stuck.push({ agent: 'RM planner', text: `${open} of yesterday's ${rmTot} RM calls were never marked done or not. TARA cannot learn from calls nobody records.` });
  }

  const findings = safe(() => db.prepare("SELECT severity, title FROM ops_finding WHERE (business_id = ? OR business_id IS NULL) AND resolved_at IS NULL ORDER BY first_seen_at DESC").all(businessId), []);
  for (const f of findings.filter((x) => x.severity !== 'info').slice(0, 5)) stuck.push({ agent: 'Watchdog', text: f.title });

  const replies = safe(() => require('../mailReply').recent(db, businessId, since), []);
  if (replies.length) did.push({ agent: 'Replies', text: `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'} came back from RMs in the last 24 hours. Latest: ${replies[0].who}: "${String(replies[0].text).slice(0, 140)}"` });

  const fc = safe(() => db.prepare("SELECT month, as_of, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId), null);
  if (fc) did.push({ agent: 'Forecast', text: `Updated to ${fc.as_of}: earned ${inr(fc.accrued_inr)} so far, heading for ${inr(fc.projected_inr)} for ${fc.month}.` });

  const opps = safe(() => db.prepare('SELECT title, realistic_inr, csp_count, how FROM opportunity WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM opportunity WHERE business_id = ?) ORDER BY realistic_inr DESC LIMIT 3').all(businessId, businessId), []);
  const growth = opps.map((o) => ({ title: o.title, worth: `${inr(o.realistic_inr)} a month across ${o.csp_count} CSPs`, how: o.how || '' }));
  // Expansion agent: where adding CSPs is most likely to pay, from what CSPs in each district really earn (see org/expansion.js)
  const exp = safe(() => require('../org/expansion').build(db, businessId), null);
  if (exp) {
    for (const d of exp.add_here.slice(0, 3)) growth.push({ title: `Add CSPs in ${d.district}, ${d.state}`, worth: `${inr(d.per_csp)} a month per CSP there`, how: d.why });
    for (const d of exp.near.slice(0, 2)) growth.push({ title: `Grow ${d.district}, ${d.state}`, worth: `${d.csps} CSP${d.csps === 1 ? '' : 's'} now`, how: d.why });
  }

  // Honest limits: things TARA is not able to do today, so they are visible rather than silently missing.
  const limits = [];
  const insightsOff = safe(() => db.prepare("SELECT value FROM business_setting WHERE business_id = ? AND key = 'insights.llm'").get(businessId), null);
  if (insightsOff && /off/i.test(String(insightsOff.value))) limits.push('The AI that writes insights is switched off (its login on the server has expired), so TARA is not researching or explaining on its own. It runs on fixed rules until that login is renewed.');
  limits.push('The product agents decide from the numbers and fixed rules, and they only propose. They do not yet write new message wording or create a new kind of agent; the wording needs your approval.');
  limits.push('TARA cannot see how much money each CSP holds (balance); it works from the bank\'s monthly report after the month ends.');

  return { generated_at: nowMs, since_hours: 24, did, stuck, growth, limits, scorecard: safe(() => require('./scorecard').build(db, businessId, nowMs), null), competition: safe(() => require('../org/competitors').build(), null) };
}

module.exports = { build };
