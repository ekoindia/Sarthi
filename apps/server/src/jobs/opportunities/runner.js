'use strict';

// Runs the Opportunity Engine once a day and stores what it found (see engine.js), then serves
// it: the ranked levers for the Command Center and the per-CSP detail the RM planner uses.

const crypto = require('node:crypto');
const { openSource } = require('../opsWatchdog/runner');
const { mappedSource } = require('../../sourceSync/mapped');
const { istParts } = require('../opsWatchdog/checks');
const { computeLevers } = require('./engine');

// Which levers an RM is actually told about today, and which are for the business to act on.
// (Kept here, next to the engine, so the screen can never claim a lever is "worked" when no
// agent touches it.)
const WORKED_BY = {
  avg_balance_slab: { who: 'RM calls', note: 'Each RM sees the exact slab uplift per CSP in the call plan.' },
  decline_recovery: { who: 'RM calls', note: 'Ranked by rupees; the biggest are called first each day.' },
  dfs_slab: { who: 'RM calls', note: 'Each RM sees the target slab per CSP and the PMJDY / APY / PMSBY / PMJJBY counts still to do.' },
  pmjjby: { who: 'RM calls', note: 'Shown with its rupee value beside the scheme gap.' },
  rural_bonus: { who: 'RM calls', note: 'Flagged on the CSP\'s call when the bonus was lost.' },
  reactivation: { who: 'RM calls', note: 'A few inactive terminals on every RM list each day.' },
  matm_install: { who: 'Business', note: 'Needs hardware and approval; not part of daily calls.' },
  passbook_printer: { who: 'Business', note: 'Needs hardware; not part of daily calls.' },
  product_losses: { who: 'Diagnosis', note: 'Tells RMs which service to ask about; not added to the total.' },
  run_rate: { who: 'Diagnosis', note: 'How fast commission has really been growing.' },
};

function runOpportunities(db, { businessId, trigger = 'scheduled', nowMs = Date.now(), source = () => mappedSource(db, businessId) }) {
  const runId = crypto.randomUUID();
  db.prepare('INSERT INTO opportunity_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, ?)').run(runId, businessId, trigger, nowMs, 'running');
  const { sourceDb, sourceMeta } = source();
  const fail = (error) => {
    db.prepare("UPDATE opportunity_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), error, runId);
    return { run_id: runId, status: 'failed', error };
  };
  if (!sourceDb) return fail((sourceMeta && sourceMeta.error) || 'source database unavailable');
  try {
    const asOf = istParts(nowMs).date;
    const { levers, perCsp } = computeLevers({ db, sourceDb, businessId });
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM opportunity WHERE business_id = ? AND as_of = ?').run(businessId, asOf);
      db.prepare('DELETE FROM opportunity_csp WHERE business_id = ? AND as_of = ?').run(businessId, asOf);
      const ins = db.prepare('INSERT INTO opportunity (business_id, as_of, lever_key, title, monthly_inr, realistic_inr, realistic_note, csp_count, basis, how, detail, computed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const l of levers) ins.run(businessId, asOf, l.lever_key, l.title, Math.round(l.monthly_inr), Math.round(l.realistic_inr || 0), l.realistic_note || null, l.csp_count, l.basis, l.how, l.detail ? JSON.stringify(l.detail) : null, nowMs);
      const insC = db.prepare('INSERT OR REPLACE INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, ?, ?, ?, ?, ?)');
      for (const c of perCsp) insC.run(businessId, asOf, c.lever_key, c.external_ref, c.monthly_inr, c.detail ? JSON.stringify(c.detail) : null);
      // keep a fortnight of history, no more
      db.prepare("DELETE FROM opportunity WHERE business_id = ? AND as_of < date(?, '-14 day')").run(businessId, asOf);
      db.prepare("DELETE FROM opportunity_csp WHERE business_id = ? AND as_of < date(?, '-14 day')").run(businessId, asOf);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    db.prepare("UPDATE opportunity_run SET status = 'completed', finished_at = ?, levers = ? WHERE id = ?").run(Date.now(), levers.length, runId);
    return { run_id: runId, status: 'completed', as_of: asOf, levers: levers.length };
  } catch (err) {
    return fail(err.message);
  } finally {
    try {
      sourceDb.close();
    } catch {
      /* already closed */
    }
  }
}

// The newest day's levers, biggest first (diagnosis last), with who works each one.
function overview(db, { businessId }) {
  const day = db.prepare('SELECT MAX(as_of) AS d FROM opportunity WHERE business_id = ?').get(businessId).d;
  if (!day) return { as_of: null, levers: [], addressable_inr: 0 };
  const rows = db.prepare('SELECT * FROM opportunity WHERE business_id = ? AND as_of = ?').all(businessId, day);
  const rank = (r) => (r.basis === 'diagnosis' ? 1 : 0);
  const levers = rows
    .map((r) => ({
      lever_key: r.lever_key, title: r.title, monthly_inr: r.monthly_inr, realistic_inr: r.realistic_inr, realistic_note: r.realistic_note, csp_count: r.csp_count, basis: r.basis, how: r.how,
      detail: r.detail ? JSON.parse(r.detail) : null, worked_by: WORKED_BY[r.lever_key] || { who: 'Business', note: '' },
    }))
    .sort((a, b) => rank(a) - rank(b) || b.monthly_inr - a.monthly_inr);
  return {
    as_of: day,
    levers,
    addressable_inr: levers.filter((l) => l.basis !== 'diagnosis' && l.basis !== 'indicative').reduce((s, l) => s + l.monthly_inr, 0),
    realistic_inr: levers.filter((l) => l.basis !== 'diagnosis').reduce((s, l) => s + (l.realistic_inr || 0), 0),
    run_rate: (levers.find((l) => l.lever_key === 'run_rate') || {}).detail || null,
    indicative_inr: levers.filter((l) => l.basis === 'indicative').reduce((s, l) => s + l.monthly_inr, 0),
  };
}

// Per-CSP detail for the planner: Map external_ref -> { lever_key -> { monthly_inr, detail } } from the newest day.
function perCspMap(db, { businessId }) {
  const day = db.prepare('SELECT MAX(as_of) AS d FROM opportunity_csp WHERE business_id = ?').get(businessId).d;
  const map = new Map();
  if (!day) return map;
  for (const r of db.prepare('SELECT lever_key, external_ref, monthly_inr, detail FROM opportunity_csp WHERE business_id = ? AND as_of = ?').all(businessId, day)) {
    if (!map.has(r.external_ref)) map.set(r.external_ref, {});
    map.get(r.external_ref)[r.lever_key] = { monthly_inr: r.monthly_inr, detail: r.detail ? JSON.parse(r.detail) : null };
  }
  return map;
}

module.exports = { runOpportunities, overview, perCspMap, WORKED_BY };
