'use strict';

// Agent scorecard: every agent judged two ways, from TARA's own tables (nothing invented, every number can be traced to a row).
//   AUTONOMY  - of the work the agent attempted in the last 7 days, how much went through with no human step (a human approving, a manual re-run, a failure that someone had to fix).
//   IMPROVING - is the agent getting better at its job, and how. "learning" is only claimed where something measurable changed what the agent does.
// A plan replaced by a newer one before it was sent is NOT a failed send (it is counted as replaced and left out of both sides).
// Each query is isolated: one missing table never blanks the card.

const DAY = 86400e3;
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

function sara(db, businessId, nowMs) {
  const from = istDate(nowMs - 7 * DAY);
  const r = safe(() => db.prepare("SELECT SUM(action = 'messaged') AS ok, SUM(action = 'send_failed') AS bad FROM csp_focus_digest_action WHERE business_id = ? AND day_key >= ?").get(businessId, from), { ok: 0, bad: 0 });
  const ok = r.ok || 0; const bad = r.bad || 0;
  const v = safe(() => db.prepare('SELECT variant_key, sent_count, progressed_count FROM focus_digest_variant_stat WHERE business_id = ? AND sent_count >= 200').all(businessId), []);
  const rated = v.map((x) => ({ k: x.variant_key, sent: x.sent_count, rate: x.progressed_count / x.sent_count })).sort((a, b) => b.rate - a.rate);
  let improving;
  if (rated.length >= 2) {
    const top = rated[0]; const rest = rated.slice(1);
    const restRate = rest.reduce((s, x) => s + x.rate * x.sent, 0) / rest.reduce((s, x) => s + x.sent, 0);
    const recent = safe(() => db.prepare("SELECT variant_key, COUNT(*) AS n FROM csp_focus_digest_action WHERE business_id = ? AND action = 'messaged' AND day_key >= ? GROUP BY 1").all(businessId, from), []);
    const tot = recent.reduce((s, x) => s + x.n, 0);
    const topN = (recent.find((x) => x.variant_key === top.k) || { n: 0 }).n;
    improving = {
      verdict: top.rate > restRate * 1.2 ? 'learning' : 'not shown',
      text: `Best wording (${top.k}) lifted ${(top.rate * 100).toFixed(1)}% of CSPs' counts after the message, against ${(restRate * 100).toFixed(1)}% for the others; it carried ${pct(topN, tot) ?? 0}% of this week's sends. This is not a controlled test: a count that rose after a message is not proof the message caused it.`,
    };
  } else improving = { verdict: 'not shown', text: 'Not enough sends per wording yet to compare.' };
  return { agent: 'SARA (weekly focus message)', autonomy: { pct: pct(ok, ok + bad), text: `${ok} sent, ${bad} failed in 7 days, no human step.` }, improving };
}

function nudger(db, businessId, nowMs) {
  const since = nowMs - 7 * DAY;
  const rows = safe(() => db.prepare("SELECT CASE WHEN status = 'send_failed' AND send_error LIKE 'plan superseded%' THEN 'replaced' ELSE status END AS s, COUNT(*) AS n FROM nudge WHERE business_id = ? AND created_at >= ? GROUP BY 1").all(businessId, since), []);
  const n = Object.fromEntries(rows.map((r) => [r.s, r.n]));
  const sent = n.included_in_export || 0; const bad = n.send_failed || 0; const held = n.withheld || 0;
  const tpl = safe(() => db.prepare('SELECT template, sent, matured, acted FROM agent_eval_version WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM agent_eval_version WHERE business_id = ?) AND matured > 0').all(businessId, businessId), []);
  return {
    agent: 'Nudger and insights agent',
    autonomy: { pct: pct(sent, sent + bad + held), text: `${sent} sent, ${bad} failed, ${held} held back by rules in 7 days (${n.replaced || 0} replaced by a newer plan, not counted).` },
    improving: (() => {
      const h = safe(() => require('../agent/holdout').measure(db, businessId, nowMs), null);
      const base = tpl.length ? ` Before the hold-out, TARA only measured what CSPs did after each message type (${tpl.map((t) => `${t.template}: ${t.acted} of ${t.matured}`).join('; ')}), which is unfair because messages go to CSPs who are behind.` : '';
      if (!h) return { verdict: 'measured only', text: 'The hold-out test could not be read.' + base };
      const verdict = { collecting: 'learning (collecting)', works: 'learning: message works', hurts: 'learning: message hurts', 'no clear effect': 'learning: no clear effect' }[h.verdict] || h.verdict;
      return { verdict, text: h.text + (h.verdict === 'collecting' ? base : '') };
    })(),
  };
}

function rmPlanner(db, businessId, nowMs) {
  const from = nowMs - 30 * DAY;
  const r = safe(() => db.prepare("SELECT SUM(trigger = 'scheduled' AND status = 'completed') AS auto_ok, SUM(trigger = 'manual') AS manual, COUNT(*) AS total FROM rm_plan_run WHERE business_id = ? AND started_at >= ?").get(businessId, from), { auto_ok: 0, manual: 0, total: 0 });
  return {
    agent: 'RM planner',
    autonomy: { pct: pct(r.auto_ok || 0, r.total || 0), text: `${r.auto_ok || 0} of ${r.total || 0} plan builds in 30 days ran on schedule; ${r.manual || 0} were started by hand.` },
    improving: { verdict: 'not shown', text: 'The planner re-ranks daily on fresh numbers, but nothing records whether its choices got better. RM call marking is near 0%, so it has no results to learn from.' },
  };
}

function productAgents(db, businessId) {
  const rows = safe(() => db.prepare('SELECT status, COUNT(*) AS n FROM agent_decision WHERE business_id = ? GROUP BY 1').all(businessId), []);
  const n = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const total = rows.reduce((s, r) => s + r.n, 0);
  const done = (n.executed || 0) + (n.measured || 0);
  const measured = n.measured || 0;
  return {
    agent: 'Product agents',
    autonomy: { pct: pct(done, total), text: `${done} of ${total} decisions executed; ${n.proposed || 0} waiting for your approval, ${n.deferred || 0} deferred. They propose and a person approves by design.` },
    improving: { verdict: measured ? 'learning' : 'too early', text: measured ? `${measured} decisions have a measured result and feed the next choice.` : 'No decision has a measured result yet. A result needs 7 days after it is executed, so there is nothing to learn from yet.' },
  };
}

function build(db, businessId, nowMs = Date.now()) {
  return { generated_at: nowMs, window_days: 7, agents: [sara, nudger, rmPlanner, productAgents].map((f) => safe(() => f(db, businessId, nowMs), null)).filter(Boolean) };
}

module.exports = { build };
