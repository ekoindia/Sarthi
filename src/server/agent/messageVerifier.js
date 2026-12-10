'use strict';

// The last gate before a message leaves TARA: every figure a message tells a person is checked AGAIN against the
// database, independently of the code that wrote the message. A message that disagrees with the live goals, or that
// rests on goal data that has stopped updating, is held back (the nudge stays planned and is retried on the next export)
// and the reason is recorded, instead of being sent wrong.
//
// Why this exists (real incident 2026-10-13): the SARA digest took its counts from a copy saved inside the focus plan
// and told CSPs numbers that were days old. The digest now reads live goals, and this gate proves it for every send.

const SCHEMES = { PMJJBY: 'pmjjby', PMSBY: 'pmsby', APY: 'apy', PMJDY: 'pmjdy' };
const MAX_DATA_AGE_MS = Number(process.env.MESSAGE_MAX_DATA_AGE_HOURS || 72) * 3600_000; // goal data older than this has stopped syncing

function liveSchemeGoals(db, meId) {
  const rows = db
    .prepare(
      `SELECT pa.external_ref AS ref, g.progress_value AS progress, g.target_value AS target, g.agent_target_value, g.agent_target_effective_period, g.current_period_start, g.updated_at
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
        WHERE g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref IN ('pmjjby', 'pmsby', 'apy', 'pmjdy')`
    )
    .all(meId);
  return new Map(rows.map((r) => [r.ref, r]));
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// SBI's own count for this CSP this month (src_month_actual), or null. It is the independent check on goal data that has stopped updating:
// the goals can be wrong in a way that looks fresh (their rows are touched daily), SBI's report cannot.
function sbiActuals(db, meId, nowMs) {
  try {
    const me = db.prepare('SELECT business_id, external_ref FROM micro_entrepreneur WHERE id = ?').get(meId);
    if (!me) return null;
    const d = new Date(nowMs);
    const month = `${MONTH_ABBR[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`;
    return db.prepare('SELECT pmjjby, pmsby, apy, pmjdy FROM src_month_actual WHERE business_id = ? AND code = ? AND month = ?').get(me.business_id, me.external_ref, month) || null;
  } catch { return null; }
}

// What a SARA digest says, read back out of its own text: the four counts and the remaining gap.
function parseDigest(text) {
  const line = /Is mahine ab tak: (.+?) enrolment hue hain/.exec(text);
  const counts = {};
  if (line) for (const m of line[1].matchAll(/(PMJJBY|PMSBY|APY|PMJDY)-(\d+)/g)) counts[SCHEMES[m[1]]] = Number(m[2]);
  const gap = /mein abhi (\d+) enrollment baki hain/.exec(text);
  return { counts, gap: gap ? Number(gap[1]) : null, hasCounts: Boolean(line) };
}

/**
 * verifyContent(db, { me, goal, content, now }) -> { ok, problems: string[], checked: string[] }
 * `content` is what buildWhatsAppExportRows is about to send for this nudge.
 */
function verifyContent(db, { me, goal, content, now = Date.now() }) {
  const problems = [];
  const checked = [];
  const live = liveSchemeGoals(db, me.id);

  if (content.shape === 'sara_digest') {
    const said = parseDigest(content.text);
    if (!said.hasCounts) problems.push('digest text has no counts line to verify');
    for (const [scheme, n] of Object.entries(said.counts)) {
      const g = live.get(scheme);
      const label = scheme.toUpperCase();
      checked.push(`${label} says ${n}`);
      if (!g) problems.push(`${label} is in the message but is not an active goal`);
      else if (Number(g.progress) !== n) problems.push(`${label} says ${n}, the database has ${Number(g.progress)}`);
    }
    // the campaign line: its targets are the campaign's own and what it says is done is the dashboard database's count
    {
      const cv = require('../org/campaign').verifyLine(db, { text: content.text, meId: me.id, nowMs: now });
      if (cv.present) { checked.push('campaign line'); for (const p of cv.problems) problems.push(p); }
    }
    // the monthly target line: its target and per-day figure are the saved plan's, and what it says is done is the dashboard database's own count
    const { LINE_OPEN, LINE_DONE } = require('../org/monthPlan');
    const open = LINE_OPEN.exec(content.text);
    const done = LINE_DONE.exec(content.text);
    if (open || done) {
      const m = db.prepare('SELECT business_id, external_ref FROM micro_entrepreneur WHERE id = ?').get(me.id);
      const plan = m ? db.prepare('SELECT target_txns, mtd_txns, per_day_txns FROM csp_month_plan WHERE business_id = ? AND csp_code = ? ORDER BY month DESC LIMIT 1').get(m.business_id, m.external_ref) : null;
      const said = { target: Number((open || done)[1]), did: Number((open || done)[2]), perDay: open ? Number(open[3]) : null };
      checked.push(`monthly target says ${said.target}, ${said.did} done`);
      if (!plan) problems.push('the message quotes a monthly target but this CSP has no plan');
      else {
        if (said.target !== Math.round(plan.target_txns)) problems.push(`monthly target says ${said.target}, the plan has ${Math.round(plan.target_txns)}`);
        if (open && said.perDay !== plan.per_day_txns) problems.push(`a day says ${said.perDay}, the plan has ${plan.per_day_txns}`);
        const d = new Date(now);
        const label = `${MONTH_ABBR[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`;
        let dash = null;
        try { dash = db.prepare('SELECT txn_count FROM src_month_actual WHERE business_id = ? AND code = ? AND month = ?').get(m.business_id, m.external_ref, label); } catch { /* the report has not been copied */ }
        const real = dash && dash.txn_count !== null && dash.txn_count !== undefined ? Number(dash.txn_count) : plan.mtd_txns;
        if (said.did !== real) problems.push(`it says ${said.did} transactions done, the dashboard database has ${real}`);
      }
    }
    // SBI's report is the check on the goals themselves: a digest must never tell a CSP fewer enrolments than SBI already shows
    const sbi = sbiActuals(db, me.id, now);
    if (sbi) {
      for (const [scheme, n] of Object.entries(said.counts)) {
        if (sbi[scheme] !== undefined && sbi[scheme] !== null && Number(sbi[scheme]) > n) problems.push(`${scheme.toUpperCase()} says ${n}, SBI's report shows ${Number(sbi[scheme])}`);
      }
    }
    const focusRef = content.focusDigestMeta && content.focusDigestMeta.focusProduct;
    if (said.gap !== null && focusRef) {
      const g = live.get(focusRef);
      if (g) {
        const expected = Math.max(0, Number(g.target) - Number(g.progress));
        checked.push(`${focusRef.toUpperCase()} gap says ${said.gap}`);
        if (expected !== said.gap) problems.push(`${focusRef.toUpperCase()} gap says ${said.gap}, the database has ${expected}`);
      }
    }
  }

  // the target-gap message carries its own numbers: gap, progress, target
  const tg = content.targetGapMeta;
  if (tg && goal) {
    const g = db.prepare('SELECT progress_value AS progress, target_value AS target, agent_target_value, agent_target_effective_period, current_period_start FROM goal WHERE id = ?').get(goal.id);
    if (g && tg.progressValue !== undefined && tg.progressValue !== null) {
      checked.push(`goal progress says ${tg.progressValue}`);
      if (Number(tg.progressValue) !== Number(g.progress)) problems.push(`progress says ${tg.progressValue}, the database has ${Number(g.progress)}`);
    }
  }

  // the words of a target message: "You're N short of this <period> T <product> target" and "You've hit this period's T <product> target"
  // must carry the goal's own target and what is really left of it, never a higher stretch target
  if (goal && typeof content.text === 'string') {
    const g = db.prepare('SELECT progress_value AS progress, target_value AS target FROM goal WHERE id = ?').get(goal.id);
    const short = /You're (\d+) short of this \S+ (\d+) .*? target/.exec(content.text);
    const hit = /You've hit this period's (\d+) .*? target/.exec(content.text);
    if (g && short) {
      checked.push(`message says ${short[1]} short of ${short[2]}`);
      if (Number(short[2]) !== Number(g.target)) problems.push(`target says ${short[2]}, the goal's target is ${Number(g.target)}`);
      const left = Math.max(0, Number(g.target) - Number(g.progress));
      if (Number(short[1]) !== left) problems.push(`it says ${short[1]} short, the goal has ${left} left to its target`);
    }
    if (g && hit) {
      checked.push(`message says target ${hit[1]} hit`);
      if (Number(hit[1]) !== Number(g.target)) problems.push(`target says ${hit[1]}, the goal's target is ${Number(g.target)}`);
    }
    // and the goal itself must not lag SBI's own report for that scheme: a CSP with 8 enrolments in SBI's report must not be told he has done none
    if (g && (short || hit)) {
      const ref = db.prepare('SELECT pa.external_ref AS ref FROM goal x JOIN product_activity pa ON pa.id = x.product_activity_id WHERE x.id = ?').get(goal.id);
      const sbi = ref ? sbiActuals(db, me.id, now) : null;
      const actual = sbi && ref.ref ? sbi[String(ref.ref).toLowerCase()] : null;
      if (actual !== null && actual !== undefined && Number(actual) > Number(g.progress)) problems.push(`the goal has ${Number(g.progress)} done, SBI's report shows ${Number(actual)}`);
    }
  }

  // the numbers must rest on data that is still being updated
  if (goal) {
    const g = db.prepare('SELECT updated_at FROM goal WHERE id = ?').get(goal.id);
    if (g && g.updated_at && now - g.updated_at > MAX_DATA_AGE_MS) {
      problems.push(`this CSP's goal data was last updated ${Math.round((now - g.updated_at) / 3600_000)} hours ago, so the daily sync has stopped for it`);
    }
  }
  return { ok: problems.length === 0, problems, checked };
}

module.exports = { verifyContent, parseDigest, MAX_DATA_AGE_MS };
