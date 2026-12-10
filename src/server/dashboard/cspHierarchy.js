'use strict';

// "How is the agent hierarchy working for THIS CSP, right now" — the same
// pipeline the Agent Journey timeline walks chronologically, laid out as the
// layers it really runs in, each with its live state for one CSP:
//
//   1 Data       sheet sync -> full-sheet snapshot -> rack-server csp_data.db
//   2 Decide     per-goal planner, CSP focus agent, insights agent
//   3 Gate       auto-ack (or a human) clears the plan
//   4 Deliver    nudge -> external WhatsApp/email platform -> confirmed result
//   5 Oversee    ops watchdog (accuracy of this CSP's numbers vs the source)
//
// Every field is a real stored row; a layer that has nothing for this CSP says
// so ("state: none") instead of being left out, so a missing layer is visible.

const { istParts } = require('../jobs/opsWatchdog/checks');
const { mappedSource } = require('../sourceSync/mapped');
const scoring = require('../jobs/growthScoring/scoring');

const SCHEMES = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];

function iso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

function dataLayer(db, me, goals, nowMs) {
  const items = [];

  const snap = db
    .prepare('SELECT data, field_count, synced_at FROM csp_sheet_snapshot WHERE micro_entrepreneur_id = ? OR external_ref = ? ORDER BY synced_at DESC LIMIT 1')
    .get(me.id, me.external_ref);
  if (snap) {
    let facts = {};
    try {
      const data = JSON.parse(snap.data);
      for (const [k, v] of Object.entries(data)) {
        if (k.includes(' :: ')) continue;
        if (/commission|^rm\b|rm name|priority|^message$|calling status/i.test(k) && facts[k] === undefined && Object.keys(facts).length < 6) facts[k] = v;
      }
    } catch {
      facts = {};
    }
    items.push({ name: 'Calling Sheet snapshot', state: 'ok', at: iso(snap.synced_at), detail: `${snap.field_count} fields held for this CSP`, facts });
  } else {
    items.push({ name: 'Calling Sheet snapshot', state: 'none', at: null, detail: 'No full-sheet snapshot row for this CSP yet.', facts: {} });
  }

  const lastSync = goals.length ? Math.max(...goals.map((g) => g.updated_at || 0)) : 0;
  items.push({
    name: 'Goals synced from sheet',
    state: goals.length ? 'ok' : 'none',
    at: iso(lastSync),
    detail: `${goals.length} goal${goals.length === 1 ? '' : 's'} tracked; last updated ${lastSync ? new Date(lastSync).toISOString() : 'never'}`,
    facts: {},
  });

  const { sourceDb, sourceMeta } = mappedSource(db, me.business_id);
  if (!sourceDb) {
    items.push({ name: 'TARA database (daily sync)', state: 'unavailable', at: null, detail: (sourceMeta && sourceMeta.error) || 'source database not readable', facts: {} });
    return items;
  }
  try {
    const { monthLabel } = istParts(nowMs);
    const ach = sourceDb.prepare('SELECT * FROM monthly_achievements WHERE code = ? AND month = ?').get(me.external_ref, monthLabel);
    const tgt = sourceDb.prepare('SELECT * FROM monthly_targets WHERE code = ? AND month = ?').get(me.external_ref, monthLabel);
    const facts = {};
    const mismatches = [];
    if (ach) {
      for (const s of SCHEMES) {
        const goal = goals.find((g) => g.product_ref === s && g.status === 'active');
        if (ach[s] != null) facts[`${s} (source)`] = ach[s];
        if (goal && ach[s] != null && Number(goal.progress_value) !== Number(ach[s])) {
          mismatches.push(`${s}: TARA ${goal.progress_value} vs source ${ach[s]}`);
        }
      }
      if (ach.commission != null) facts['commission this month (source)'] = ach.commission;
    }
    if (tgt && tgt.comm_target != null) facts['commission target (source)'] = tgt.comm_target;
    items.push({
      name: 'TARA database (daily sync)',
      state: !ach ? 'none' : mismatches.length ? 'mismatch' : 'ok',
      at: iso(sourceMeta.mtimeMs),
      detail: !ach ? `No ${monthLabel} row for this CSP in the source.` : mismatches.length ? `TARA differs from source — ${mismatches.join('; ')}` : 'TARA scheme numbers match the source.',
      facts,
    });
  } catch (err) {
    items.push({ name: 'TARA database (daily sync)', state: 'unavailable', at: null, detail: err.message, facts: {} });
  } finally {
    try {
      sourceDb.close();
    } catch {
      /* already closed */
    }
  }
  return items;
}

function decideLayer(db, me, goals) {
  const items = [];

  const goalIds = goals.map((g) => g.id);
  let plans = [];
  if (goalIds.length) {
    plans = db
      .prepare(
        `SELECT p.*, g.id AS gid FROM agent_plan p JOIN goal g ON g.id = p.goal_id
          WHERE p.goal_id IN (${goalIds.map(() => '?').join(',')}) AND p.superseded_by IS NULL
          ORDER BY p.last_planned_at DESC`
      )
      .all(...goalIds);
  }
  items.push({
    name: 'Per-Goal Planner',
    state: plans.length ? 'ok' : 'none',
    at: iso(plans[0] && plans[0].last_planned_at),
    detail: plans.length
      ? plans.map((p) => `${(goals.find((g) => g.id === p.gid) || {}).product_name || 'goal'}: ${p.status} via ${p.recommended_channel}`).join(' · ')
      : 'No current plan for any goal.',
    facts: {},
  });

  const focus = db.prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? ORDER BY version DESC LIMIT 1').get(me.id);
  const focusGoal = focus && goals.find((g) => g.id === focus.focus_goal_id);
  items.push({
    name: 'CSP Focus Agent',
    state: focus ? 'ok' : 'none',
    at: iso(focus && focus.last_planned_at),
    detail: focus ? `Focus: ${focusGoal ? focusGoal.product_name || focusGoal.title : 'unknown goal'} — ${focus.focus_reason}` : 'No focus chosen (fewer than 2 active goals, or not yet run).',
    facts: {},
  });

  for (const [metric, label, unit] of [['commission', 'Commission growth', 'Rs '], ['activity', 'Activity growth', '']]) {
    const rows = db
      .prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND level = 'csp' AND node_key = ?")
      .all(me.business_id, metric, me.external_ref)
      .sort((x, y) => (y.provisional - x.provisional) || (x.computed_at - y.computed_at));
    const gOpen = rows.find((g) => g.provisional);
    const closed = rows.filter((g) => !g.provisional).sort((x, y) => scoring.parseMonth(y.month) - scoring.parseMonth(x.month));
    const gClosed = closed[0];
    const line = (g) => `${g.month}: ${g.status} — ${unit}${Math.round(g.revenue)} vs ${unit}${Math.round(g.comparator)}${g.growth_pct === null ? '' : ` (${g.growth_pct >= 0 ? '+' : ''}${g.growth_pct.toFixed(1)}%)`}, rank ${g.rank_in_parent}/${g.sibling_count} in district`;
    const head = gOpen || gClosed;
    items.push({
      name: label,
      state: !head ? 'none' : head.status === 'degrow' ? 'failed' : 'ok',
      at: iso(head && head.computed_at),
      detail: !head ? 'No growth score for this CSP yet.' : [gOpen && `${line(gOpen)} (so far)`, gClosed && line(gClosed)].filter(Boolean).join(' · '),
      facts: {},
    });
  }

  const rmDecision = db
    .prepare('SELECT * FROM rm_plan_decision WHERE business_id = ? AND external_ref = ? ORDER BY plan_date DESC LIMIT 1')
    .get(me.business_id, me.external_ref);
  items.push({
    name: 'RM Planner Agent',
    state: !rmDecision ? 'none' : rmDecision.decision === 'called' ? 'ok' : 'pending',
    at: iso(rmDecision && rmDecision.decided_at),
    detail: rmDecision
      ? `${rmDecision.plan_date} — ${rmDecision.decision === 'called' ? `on ${rmDecision.rm_name}'s call list. ` : `not on ${rmDecision.rm_name}'s call list. `}${rmDecision.reason}`
      : 'No RM plan decision for this CSP yet.',
    facts: {},
  });

  const insight = db.prepare('SELECT * FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 1').get(me.id);
  items.push({
    name: 'Insights Agent',
    state: insight ? 'ok' : 'none',
    at: iso(insight && insight.created_at),
    detail: insight ? `Severity ${insight.severity}: ${insight.assessment}` : 'No insight recorded for this CSP.',
    facts: {},
  });
  return { items, plans };
}

function gateLayer(plans) {
  if (!plans.length) return [{ name: 'Auto-Ack / human review', state: 'none', at: null, detail: 'Nothing to acknowledge.', facts: {} }];
  const acked = plans.filter((p) => p.acknowledged_at);
  const auto = acked.filter((p) => p.acknowledged_by === 'system:auto-ack-agent').length;
  return [
    {
      name: 'Auto-Ack / human review',
      state: acked.length === plans.length ? 'ok' : 'pending',
      at: iso(Math.max(0, ...acked.map((p) => p.acknowledged_at))),
      detail: `${acked.length} of ${plans.length} current plans acknowledged (${auto} by auto-ack, ${acked.length - auto} by a person).`,
      facts: {},
    },
  ];
}

function deliverLayer(db, me, businessId) {
  const items = [];
  const nudge = db
    .prepare('SELECT * FROM nudge WHERE micro_entrepreneur_id = ? ORDER BY scheduled_for DESC, updated_at DESC LIMIT 1')
    .get(me.id);
  if (!nudge) {
    items.push({ name: 'Nudge', state: 'none', at: null, detail: 'No nudge has ever been created for this CSP.', facts: {} });
    return items;
  }
  const label = {
    planned: 'Planned — waiting for the daily external send',
    included_in_export: 'Handed to the external platform (claimed) — send result not recorded per message',
    sent: 'Sent',
    send_failed: `Failed — ${nudge.send_error || 'no reason recorded'}`,
    withheld: `Withheld — ${nudge.withheld_reason || 'no reason recorded'}`,
  }[nudge.status] || nudge.status;
  items.push({
    name: `Latest nudge (${nudge.channel}, for ${nudge.scheduled_for})`,
    state: nudge.status === 'send_failed' ? 'failed' : nudge.status === 'withheld' ? 'withheld' : 'ok',
    at: iso(nudge.sent_at || nudge.updated_at),
    detail: label,
    facts: { message: nudge.what, shape: nudge.export_shape || null },
  });

  const run = db
    .prepare('SELECT * FROM external_send_run WHERE business_id = ? AND channel = ? AND run_date = ? ORDER BY started_at DESC LIMIT 1')
    .get(businessId, nudge.channel === 'email' ? 'email' : 'whatsapp', nudge.scheduled_for);
  items.push(
    run
      ? {
          name: `External ${run.channel} send run (${run.run_date})`,
          state: run.status === 'aborted' ? 'failed' : run.status === 'running' ? 'pending' : 'ok',
          at: iso(run.finished_at || run.updated_at),
          detail: `${run.status}: ${run.sent ?? 0} sent, ${run.failed ?? 0} failed of ${run.claimed ?? '?'} claimed (whole run, not this CSP alone)`,
          facts: {},
        }
      : { name: 'External send run', state: 'none', at: null, detail: `No external send run reported for ${nudge.scheduled_for}.`, facts: {} }
  );
  return items;
}

function overseeLayer(db) {
  const open = db.prepare("SELECT severity, title FROM ops_finding WHERE resolved_at IS NULL ORDER BY CASE severity WHEN 'crit' THEN 0 ELSE 1 END").all();
  const last = db.prepare('SELECT finished_at FROM ops_watchdog_run ORDER BY started_at DESC LIMIT 1').get();
  return [
    {
      name: 'Ops Watchdog',
      state: open.some((f) => f.severity === 'crit') ? 'failed' : open.length ? 'pending' : 'ok',
      at: iso(last && last.finished_at),
      detail: open.length ? `${open.length} open finding${open.length === 1 ? '' : 's'}: ${open.map((f) => f.title).join('; ')}` : 'All pipeline checks passing.',
      facts: {},
    },
  ];
}

function buildCspHierarchy(db, me, goals, nowMs = Date.now()) {
  const goalRows = goals.map((g) => ({ ...g, progress_value: g.progress_value }));
  const decide = decideLayer(db, me, goalRows);
  return {
    layers: [
      { key: 'data', title: '1 · Data', blurb: 'Where this CSP\'s numbers come from, and whether they agree', items: dataLayer(db, me, goalRows, nowMs) },
      { key: 'decide', title: '2 · Decide', blurb: 'The agents that choose what to say', items: decide.items },
      { key: 'gate', title: '3 · Gate', blurb: 'Who cleared the plan to go out', items: gateLayer(decide.plans) },
      { key: 'deliver', title: '4 · Deliver', blurb: 'What actually left TARA, and what came back', items: deliverLayer(db, me, me.business_id) },
      { key: 'oversee', title: '5 · Oversee', blurb: 'The watchdog checking all of the above', items: overseeLayer(db) },
    ],
  };
}

module.exports = { buildCspHierarchy };
