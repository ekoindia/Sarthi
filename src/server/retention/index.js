'use strict';

// Pruning of history the agents pile up. Two rules, both conservative, both a dry run unless told otherwise.
//
//   1. Old plan versions. The planner writes a new version of a goal's plan every time it re-plans and marks the old one superseded (up to 100+ per goal). A superseded plan
//      older than PLAN_DAYS is deleted, EXCEPT any plan something still points at: a message (nudge) it made, feedback on it, or a kept plan that names it as its successor. So
//      the reason behind every message ever sent is kept; only unused drafts go. The current plan of a goal (superseded_by IS NULL) is never touched.
//   2. Expired daily snapshots. The planner's goal_progress, the scheme_status, rollup, top_opportunity, growth_status and last_call context items are rewritten every day with a
//      short life (valid_until). Once expired for more than SNAPSHOT_DAYS they are deleted. Instructions, SBI directives, calendar, RM outcomes and inactivity items are people's or
//      the bank's input and are never touched. Deleting a context item removes its agent_input rows with it (ON DELETE CASCADE).
//
//   run(db, { businessId, nowMs, dryRun = true })  ->  { dryRun, plans, snapshots, bytes_note }

const crypto = require('node:crypto');

const PLAN_DAYS = 30;
const SNAPSHOT_DAYS = 14;
const SNAPSHOT_KINDS = ['goal_progress', 'scheme_status', 'rollup', 'top_opportunity', 'growth_status', 'last_call'];
const BATCH = 2000;
const DAY = 86400e3;

/** the superseded plans that can go: old, and nothing points at them (directly, or through a kept plan's successor link) */
function planCandidates(db, businessId, nowMs) {
  const cutoff = nowMs - PLAN_DAYS * DAY;
  const S = new Set(db.prepare(
    `SELECT p.id FROM agent_plan p
      WHERE p.business_id = ? AND p.superseded_by IS NOT NULL AND p.created_at < ?
        AND NOT EXISTS (SELECT 1 FROM nudge n WHERE n.agent_plan_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM agent_feedback f WHERE f.agent_plan_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM agent_feedback_applied_plan a WHERE a.agent_plan_id = p.id)`).all(businessId, cutoff).map((r) => r.id));
  const next = new Map(db.prepare('SELECT id, superseded_by FROM agent_plan WHERE business_id = ? AND superseded_by IS NOT NULL').all(businessId).map((r) => [r.id, r.superseded_by]));
  // a plan we keep names its successor: that successor must stay too, and so must whatever it names in turn
  const stack = [];
  for (const [id, succ] of next) if (!S.has(id) && S.has(succ)) { S.delete(succ); stack.push(succ); }
  while (stack.length) {
    const succ = next.get(stack.pop());
    if (succ && S.has(succ)) { S.delete(succ); stack.push(succ); }
  }
  return [...S];
}

function run(db, { businessId, nowMs = Date.now(), dryRun = true } = {}) {
  if (!businessId) throw new Error('Name a businessId.');
  const plans = planCandidates(db, businessId, nowMs);
  const snapCut = nowMs - SNAPSHOT_DAYS * DAY;
  const marks = SNAPSHOT_KINDS.map(() => '?').join(',');
  const snapWhere = `business_id = ? AND kind IN (${marks}) AND valid_until IS NOT NULL AND valid_until < ?`;
  const snapArgs = [businessId, ...SNAPSHOT_KINDS, snapCut];
  const snapshots = db.prepare(`SELECT COUNT(*) AS n FROM context_item WHERE ${snapWhere}`).get(...snapArgs).n;
  const out = { dryRun, rules: { plan_days: PLAN_DAYS, snapshot_days: SNAPSHOT_DAYS, snapshot_kinds: SNAPSHOT_KINDS }, plans: plans.length, snapshots };
  if (dryRun) return out;

  db.exec('BEGIN');
  try {
    for (let i = 0; i < plans.length; i += BATCH) {
      const part = plans.slice(i, i + BATCH);
      db.prepare(`DELETE FROM agent_plan WHERE id IN (${part.map(() => '?').join(',')})`).run(...part);
    }
    db.prepare(`DELETE FROM context_item WHERE ${snapWhere}`).run(...snapArgs);
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length) throw new Error(`pruning would leave ${bad.length} broken link(s); nothing was deleted`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return out;
}

// The safety limit of one scheduled run. The first tidy-up removes years of piled-up history; after that a week is about 30,000 plan versions. A run that would delete more than
// this is stopped and recorded as 'skipped' so a person looks first (then it can be run by hand: node scripts/prune_history.js --apply).
const MAX_PLANS_PER_RUN = Number(process.env.RETENTION_MAX_PLANS) || 150_000;
const MAX_SNAPSHOTS_PER_RUN = Number(process.env.RETENTION_MAX_SNAPSHOTS) || 150_000;

/** One recorded run: look first, stop if it is more than the limit, otherwise delete and write down what went. Never throws. */
function runRecorded(db, { businessId, nowMs = Date.now(), trigger = 'scheduled' } = {}) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO retention_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, 'running')").run(id, businessId, trigger, nowMs);
  const done = (status, plans = 0, snapshots = 0, error = null) => db.prepare('UPDATE retention_run SET status = ?, finished_at = ?, plans = ?, snapshots = ?, error = ? WHERE id = ?').run(status, Date.now(), plans, snapshots, error, id);
  try {
    const look = run(db, { businessId, nowMs, dryRun: true });
    if (look.plans > MAX_PLANS_PER_RUN || look.snapshots > MAX_SNAPSHOTS_PER_RUN) {
      done('skipped', 0, 0, `It would delete ${look.plans.toLocaleString('en-IN')} plan versions and ${look.snapshots.toLocaleString('en-IN')} snapshots, more than the safety limit (${MAX_PLANS_PER_RUN.toLocaleString('en-IN')} / ${MAX_SNAPSHOTS_PER_RUN.toLocaleString('en-IN')}). Check, then run it by hand.`);
      return { id, status: 'skipped', plans: 0, snapshots: 0 };
    }
    const r = run(db, { businessId, nowMs, dryRun: false });
    done('completed', r.plans, r.snapshots);
    return { id, status: 'completed', plans: r.plans, snapshots: r.snapshots };
  } catch (e) {
    done('failed', 0, 0, String(e && e.message).slice(0, 300));
    return { id, status: 'failed', error: String(e && e.message) };
  }
}

module.exports = { run, runRecorded, planCandidates, PLAN_DAYS, SNAPSHOT_DAYS, SNAPSHOT_KINDS, MAX_PLANS_PER_RUN, MAX_SNAPSHOTS_PER_RUN };
