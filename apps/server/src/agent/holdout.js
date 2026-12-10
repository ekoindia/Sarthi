'use strict';

// The nudger's learning loop. Until now the nudger only MEASURED ("did the number go up after the message?") and nothing it measured changed what it did, and that measure
// was unfair anyway: messages go to CSPs who are behind, so they can look worse than CSPs nobody messaged. The honest way to learn what a message does is a control group:
//   - each week, HOLDOUT_PCT of CSPs (picked by a fixed hash of CSP + week, so the same CSP stays in the group for the whole week) do NOT get the monthly-progress message;
//   - everyone else gets it as before;
//   - a week later both groups are compared on the same question: did the goal the message was about go up within 7 days?
// The difference is the real effect of the message. When it is not clearly positive, the scorecard says so and proposes sending less.
// Only the routine monthly-progress message is ever held out. Messages that alert or reward (E.Y.E.S, commission, slab, achieved, SARA) are never held back.

const crypto = require('crypto');

const HOLDOUT_PCT = Number(process.env.NUDGE_HOLDOUT_PCT || 10);
const HOLDOUT_SHAPES = ['monthly_progress'];
const DAY = 86400e3;
const MIN_PER_ARM = 200;

const mondayOf = (ms) => {
  const d = new Date(ms + 5.5 * 3600e3);
  const dow = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow)).toISOString().slice(0, 10);
};

function inHoldout(businessId, meId, week, pct = HOLDOUT_PCT) {
  const h = crypto.createHash('sha256').update(`${businessId}|${meId}|${week}`).digest();
  return (h.readUInt32BE(0) % 10000) < pct * 100;
}

// Called just before a planned nudge is claimed. True = this message is held back (it is recorded, and the nudge is marked withheld with the reason). Never throws.
function apply(db, { businessId, nudge, shape, now = Date.now() }) {
  try {
    if (!HOLDOUT_PCT || !HOLDOUT_SHAPES.includes(shape)) return false;
    const week = mondayOf(now);
    if (!inHoldout(businessId, nudge.micro_entrepreneur_id, week)) return false;
    const because = `Hold-out group (week of ${week}): this CSP is deliberately not sent the monthly-progress message this week, so TARA can measure what the message really changes.`;
    const done = db.prepare("UPDATE nudge SET status = 'withheld', withheld_reason = 'operator_suppressed', because = ?, updated_at = ? WHERE id = ? AND status = 'planned'").run(because, now, nudge.id).changes === 1;
    if (done) {
      db.prepare('INSERT OR IGNORE INTO nudge_holdout (nudge_id, business_id, micro_entrepreneur_id, goal_id, shape, week, held_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(nudge.id, businessId, nudge.micro_entrepreneur_id, nudge.goal_id || null, shape, week, now);
    }
    return done;
  } catch (e) {
    if (process.env.DEBUG_HOLD) console.error(e);
    return false;
  }
}

// Times at which each goal grew (a higher running total, or a positive delta). Same rule the evaluator uses.
function growthTimes(db, businessId, sinceMs) {
  const rows = db.prepare(`SELECT goal, at FROM (
      SELECT pe.goal_id AS goal, pe.recorded_at AS at, pe.value AS value, pe.value_kind AS kind,
             LAG(pe.value) OVER (PARTITION BY pe.goal_id ORDER BY pe.occurred_on, pe.recorded_at) AS prev
        FROM progress_event pe WHERE pe.business_id = ? AND pe.superseded_at IS NULL AND pe.deleted_at IS NULL AND pe.recorded_at >= ?
    ) WHERE at >= ? AND ((kind = 'delta' AND value > 0) OR (kind = 'absolute' AND prev IS NOT NULL AND value > prev)) ORDER BY at`).all(businessId, sinceMs - 3 * DAY, sinceMs);
  const per = new Map();
  for (const r of rows) {
    if (!per.has(r.goal)) per.set(r.goal, []);
    per.get(r.goal).push(r.at);
  }
  return per;
}

// -> { sent, held, sent_rate, held_rate, lift_pp, z, verdict, text }. Only messages old enough to be judged (7 days) count.
function measure(db, businessId, nowMs = Date.now()) {
  const cutoff = nowMs - 7 * DAY;
  const since = nowMs - 60 * DAY;
  const held = db.prepare('SELECT goal_id AS goal, held_at AS at FROM nudge_holdout WHERE business_id = ? AND held_at >= ? AND held_at <= ?').all(businessId, since, cutoff);
  const marks = HOLDOUT_SHAPES.map(() => '?').join(',');
  const sent = db.prepare(`SELECT goal_id AS goal, updated_at AS at FROM nudge WHERE business_id = ? AND status = 'included_in_export' AND export_shape IN (${marks}) AND updated_at >= ? AND updated_at <= ?`).all(businessId, ...HOLDOUT_SHAPES, since, cutoff);
  const prog = growthTimes(db, businessId, since);
  const acted = (rows) => rows.filter((m) => (prog.get(m.goal) || []).some((t) => t > m.at && t <= m.at + 7 * DAY)).length;
  const a = acted(sent);
  const b = acted(held);
  const ps = sent.length ? a / sent.length : 0;
  const ph = held.length ? b / held.length : 0;
  const pooled = (a + b) / Math.max(1, sent.length + held.length);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / Math.max(1, sent.length) + 1 / Math.max(1, held.length)));
  const z = se > 0 ? (ps - ph) / se : 0;
  const lift = (ps - ph) * 100;
  const pc = (x) => `${(x * 100).toFixed(1)}%`;
  let verdict;
  let text;
  if (sent.length < MIN_PER_ARM || held.length < MIN_PER_ARM) {
    verdict = 'collecting';
    text = `Hold-out test running: ${HOLDOUT_PCT}% of CSPs are not sent the monthly-progress message each week. So far ${sent.length} sent and ${held.length} held-back messages are old enough to judge; at least ${MIN_PER_ARM} of each are needed before TARA says what the message changes.`;
  } else if (z > 1.96) {
    verdict = 'works';
    text = `Control group says the monthly-progress message works: ${pc(ps)} of CSPs sent it grew their number within 7 days, against ${pc(ph)} of those held back (+${lift.toFixed(1)} points, clearly more than chance).`;
  } else if (z < -1.96) {
    verdict = 'hurts';
    text = `Control group says the monthly-progress message may be hurting: ${pc(ps)} of CSPs sent it grew within 7 days, against ${pc(ph)} of those held back (${lift.toFixed(1)} points). Proposal: send it to fewer CSPs.`;
  } else {
    verdict = 'no clear effect';
    text = `Control group shows no clear effect from the monthly-progress message: ${pc(ps)} sent against ${pc(ph)} held back (${lift >= 0 ? '+' : ''}${lift.toFixed(1)} points, within chance). Proposal: cut how often it is sent and save the messages for CSPs it helps.`;
  }
  return { sent: sent.length, held: held.length, sent_rate: ps, held_rate: ph, lift_pp: lift, z, verdict, text };
}

module.exports = { apply, measure, inHoldout, mondayOf, HOLDOUT_PCT, HOLDOUT_SHAPES };
