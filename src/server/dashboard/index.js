'use strict';

// HTTP surface for the Segmented Platform Dashboard (docs/api-contract.md §9,
// docs/prd.md §6): GET /dashboard/summary|goals|plans|trends, GET/POST/DELETE
// /dashboard-segments. The Dashboard UI (web/src/features/dashboard) was built against
// this surface but the server never exposed it — that gap 404'd every dashboard load
// (README "Known limitations"). Every read here is real SQL against the persisted
// goal/agent_plan/nudge/progress_event/dashboard_segment tables; nothing is mocked.
//
// Trend note (GET /dashboard/trends): this schema (migrations/0002) has no historical
// rollup/snapshot table (the `read_business_daily_kpi` etc. summary tables
// docs/system-architecture.md §7 describes as a *future* Layer-2 were never shipped as
// migrations) — goal.pace_status/progress_pct are a live, current-moment rollup, not a
// time series. So the monthly series below is a best-effort derivation from data that
// IS genuinely dated (progress_event.occurred_on): each month bucket is "goals with a
// progress_event that month, evaluated against their CURRENT pace_status/target" —
// real persisted data, honestly not a true historical point-in-time reconstruction.

const { buildCspHierarchy } = require('./cspHierarchy');
const { resolveScopeBusinessId, AuthorizationError } = require('../agent/router');
const {
  PLAN_SELECT,
  buildPlanWhere,
  sortClause,
  rowToSummary,
  encodeCursor,
  decodeOffset,
  resolveListBusinessScope,
} = require('../agent/plansRouter');
const { config: agentConfig } = require('../agent/config');
const { buildEmailContent, pickShape } = require('../jobs/nudgeSender/emailTemplate');
const { buildWhatsAppContent } = require('../jobs/nudgeSender/whatsappTemplate');
const { buildVoiceNoteScript } = require('../jobs/nudgeSender/voiceNote');
const { getOperationalHeadBrief } = require('../agent/leadership');
const supervisorHeartbeat = require('../jobs/supervisor/heartbeat');
const ruralCommission = require('../jobs/ruralCommission/runner');
const inactivityControl = require('../jobs/inactivityControl/runner');
const focusDigestRunner = require('../jobs/focusDigest/runner');
const { VARIANTS_BY_KEY } = require('../jobs/focusDigest/variants');

const PREFIX_DASHBOARD = '/api/v1/dashboard';
const PREFIX_SEGMENTS = '/api/v1/dashboard-segments';
const MONTH_LOOKBACK = 6;

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function errorBody(code, message, fieldErrors) {
  return { error: { code, message, ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}) } };
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
function isoFromEpoch(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

// A businessId `IN (...)` clause (or nothing, for an operator's platform-wide "all"
// view) against whichever alias owns a `business_id` column in the query it's spliced
// into. Mirrors agent/plansRouter.js's scoping so every KPI honors the same tenancy
// rule (deny-by-default; an Operator's "all" is explicit, never an admin's default).
function bizClause(alias, scope) {
  if (scope.all) return { sql: '1 = 1', params: [] };
  return { sql: `${alias}.business_id IN (${scope.businessIds.map(() => '?').join(',')})`, params: [...scope.businessIds] };
}

function requireScope(actor, query) {
  const scope = resolveListBusinessScope(actor, query);
  if (scope.error) throw new AuthorizationError('business_scope_required', 'A businessId within your scope is required');
  return scope;
}

// ---------------------------------------------------------------------------------
// GET /dashboard/summary
// ---------------------------------------------------------------------------------
function getSummary(db, actor, query) {
  const scope = requireScope(actor, query);
  const asOf = today();
  const windowFrom = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  const thirtyDaysAgoMs = Date.now() - 30 * 86400000;

  const meBiz = bizClause('me', scope);
  const goalBiz = bizClause('g', scope);
  const planBiz = bizClause('ap', scope);
  const fbBiz = bizClause('af', scope);

  const meFilters = [];
  const meParams = [];
  if (query.tier) {
    meFilters.push('me.tier = ?');
    meParams.push(query.tier);
  }
  if (query.geo_state) {
    meFilters.push('me.geo_state = ?');
    meParams.push(query.geo_state);
  }
  const meExtra = meFilters.length ? ` AND ${meFilters.join(' AND ')}` : '';

  // Real sends that happen OUTSIDE the nudge/agent_plan pipeline: SARA/Eric/
  // E.Y.E.S ran as standalone autonomous jobs earlier (before 2026-08-27's
  // "everything should be interconnected" request moved SARA/Eric's SEND
  // step into the real Nudge pipeline) and still can via each job's own
  // "Run now" manual fallback — those real sends land in their own audit
  // tables (csp_focus_digest_action / csp_rural_commission_action /
  // csp_inactivity_action), not `nudge`. A CSP genuinely reached by one of
  // these is just as real as one reached via an acknowledged Nudge, so
  // every real-reach KPI below unions this in — otherwise a batch like the
  // 353 real CSPs SARA's standalone run reached on 2026-08-27 would read as
  // "0 partners nudged" purely because of which internal table happened to
  // record it, not because anything was fake or nothing was sent.
  function standaloneSentUnion(alias, asOfDate) {
    const focusBiz = bizClause(alias, scope);
    const ruralBiz = bizClause(alias, scope);
    const eyesBiz = bizClause(alias, scope);
    const dateExpr = `strftime('%Y-%m-%d', ${alias}.created_at/1000, 'unixepoch')`;
    return {
      sql: `SELECT ${alias}.micro_entrepreneur_id AS me_id, 'whatsapp' AS channel FROM csp_focus_digest_action ${alias}
              WHERE ${dateExpr} = ? AND ${alias}.action = 'messaged' AND ${focusBiz.sql}
            UNION ALL
            SELECT ${alias}.micro_entrepreneur_id AS me_id, 'email' AS channel FROM csp_rural_commission_action ${alias}
              WHERE ${dateExpr} = ? AND ${alias}.action = 'messaged' AND ${ruralBiz.sql}
            UNION ALL
            SELECT ${alias}.micro_entrepreneur_id AS me_id, 'email' AS channel FROM csp_inactivity_action ${alias}
              WHERE ${dateExpr} = ? AND ${alias}.action = 'messaged' AND ${eyesBiz.sql}`,
      params: [asOfDate, ...focusBiz.params, asOfDate, ...ruralBiz.params, asOfDate, ...eyesBiz.params],
    };
  }

  // "Nudged" must mean genuinely reached — real-time channels that actually
  // sent (status='sent'), or SMS/Call queued into the human-managed daily
  // export a real operator sends outside the app (status='included_in_export',
  // a legitimate distinct real channel, not a failure). `status != 'withheld'`
  // used to also count 'planned' (not even attempted yet) and 'send_failed'
  // (attempted and did NOT reach the partner) as "nudged" — found live
  // 2026-08-27: every one of 475 "partners nudged today" actually had
  // status='send_failed', meaning the true number of partners genuinely
  // reached that day was 0, not 475.
  const nudgedStandalone = standaloneSentUnion('a1', asOf);
  const nudgedRow = db
    .prepare(
      `SELECT COUNT(DISTINCT me_id) AS n FROM (
         SELECT n.micro_entrepreneur_id AS me_id
         FROM nudge n JOIN agent_plan ap ON ap.id = n.agent_plan_id
         WHERE n.scheduled_for = ? AND n.status IN ('sent', 'included_in_export') AND ${planBiz.sql}
         UNION
         SELECT me_id FROM (${nudgedStandalone.sql})
       )`
    )
    .get(asOf, ...planBiz.params, ...nudgedStandalone.params);

  const activeMeRow = db
    .prepare(`SELECT COUNT(*) AS n FROM micro_entrepreneur me WHERE me.status='active' AND me.deleted_at IS NULL AND ${meBiz.sql}${meExtra}`)
    .get(...meBiz.params, ...meParams);
  const coveredMeRow = db
    .prepare(
      `SELECT COUNT(DISTINCT g.micro_entrepreneur_id) AS n FROM goal g
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       WHERE g.status='active' AND g.deleted_at IS NULL AND ${goalBiz.sql}${meExtra}`
    )
    .get(...goalBiz.params, ...meParams);

  // Same real-reach definition as nudgedRow above — a channel-mix breakdown
  // of who was actually nudged, not who was attempted-or-failed. Includes
  // the same standalone-agent real sends nudgedRow does.
  const channelStandalone = standaloneSentUnion('a2', asOf);
  const channelRows = db
    .prepare(
      `SELECT channel, COUNT(*) AS n FROM (
         SELECT n.micro_entrepreneur_id AS me_id, n.channel AS channel
         FROM nudge n JOIN agent_plan ap ON ap.id = n.agent_plan_id
         WHERE n.scheduled_for = ? AND n.status IN ('sent', 'included_in_export') AND ${planBiz.sql}
         UNION ALL
         ${channelStandalone.sql}
       ) GROUP BY channel`
    )
    .all(asOf, ...planBiz.params, ...channelStandalone.params);
  const channelMix = { sms: 0, whatsapp: 0, email: 0, call: 0 };
  for (const row of channelRows) if (channelMix[row.channel] !== undefined) channelMix[row.channel] = row.n;

  const plansGeneratedRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_plan ap WHERE ap.planned_for = ? AND ap.superseded_by IS NULL AND ${planBiz.sql}`)
    .get(asOf, ...planBiz.params);
  const pendingAckRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_plan ap WHERE ap.superseded_by IS NULL AND ap.acknowledged_at IS NULL AND ${planBiz.sql}`)
    .get(...planBiz.params);
  // "Executed" = a real message that actually went out today (nudge.status = 'sent'),
  // scoped the same way plansGeneratedRow is — the generated/executed pair this
  // answers "of today's plans, how many actually turned into a real send" (a plan
  // can still be legitimately un-executed: parked, awaiting acknowledgment, or its
  // send window hasn't arrived yet today).
  const plansExecutedRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM nudge n JOIN agent_plan ap ON ap.id = n.agent_plan_id
       WHERE n.scheduled_for = ? AND n.status = 'sent' AND ${planBiz.sql}`
    )
    .get(asOf, ...planBiz.params);

  let exportStatus = null;
  if (!scope.all && scope.businessIds.length === 1) {
    const row = db
      .prepare('SELECT * FROM daily_plan_export WHERE business_id = ? ORDER BY generated_at DESC LIMIT 1')
      .get(scope.businessIds[0]);
    if (row) exportStatus = { plan_date: row.plan_date, status: row.status, generated_at: isoFromEpoch(row.generated_at) };
  }

  // Same real-reach definition as nudgedRow above — a nudge that failed to
  // send never actually reached this partner, so it shouldn't count toward
  // "how many times have we contacted them" for the fatigue-cap display.
  const fatigueRows = db
    .prepare(
      `SELECT me.id AS me_id, COALESCE(b.nudge_frequency_cap, ?) AS cap,
              (SELECT COUNT(*) FROM nudge n WHERE n.micro_entrepreneur_id = me.id AND n.status IN ('sent', 'included_in_export')
                 AND n.scheduled_for >= ? AND n.scheduled_for <= ?) AS cnt
       FROM micro_entrepreneur me JOIN business b ON b.id = me.business_id
       WHERE me.status = 'active' AND me.deleted_at IS NULL AND ${meBiz.sql}${meExtra}`
    )
    .all(agentConfig.guardrails.platformFrequencyCap, windowFrom, asOf, ...meBiz.params, ...meParams);
  const fatiguePct = fatigueRows.length
    ? (fatigueRows.filter((r) => r.cnt > r.cap).length / fatigueRows.length) * 100
    : 0;

  const feedbackCountRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_feedback af WHERE af.created_at >= ? AND ${fbBiz.sql}`)
    .get(thirtyDaysAgoMs, ...fbBiz.params);
  const recentPlansRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_plan ap WHERE ap.created_at >= ? AND ${planBiz.sql}`)
    .get(thirtyDaysAgoMs, ...planBiz.params);
  const trustSignalRate = recentPlansRow.n ? Math.round((feedbackCountRow.n / recentPlansRow.n) * 1000) : 0;

  const goalRows = db
    .prepare(
      `SELECT g.goal_type AS goal_type, g.pace_status AS pace_status, COUNT(*) AS n
       FROM goal g JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       WHERE g.status = 'active' AND g.deleted_at IS NULL AND ${goalBiz.sql}${meExtra}
       GROUP BY g.goal_type, g.pace_status`
    )
    .all(...goalBiz.params, ...meParams);
  const inProgressByType = { monthly_recurring: 0, one_time: 0 };
  const achievedByType = { monthly_recurring: 0, one_time: 0 };
  for (const row of goalRows) {
    if (row.pace_status === 'achieved') achievedByType[row.goal_type] += row.n;
    else inProgressByType[row.goal_type] += row.n;
  }

  const activityRow = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN g.pace_status = 'achieved' THEN 1 ELSE 0 END) AS achieved
       FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       WHERE pa.kind = 'activity' AND g.deleted_at IS NULL AND ${goalBiz.sql}${meExtra}`
    )
    .get(...goalBiz.params, ...meParams);

  return {
    as_of: asOf,
    entrepreneurs_nudged_count: nudgedRow.n,
    coverage_pct: activeMeRow.n ? Math.round((coveredMeRow.n / activeMeRow.n) * 1000) / 10 : 0,
    channel_mix: channelMix,
    plans_generated_count: plansGeneratedRow.n,
    plans_executed_count: plansExecutedRow.n,
    plans_pending_ack_count: pendingAckRow.n,
    export_status: exportStatus,
    fatigue_pct: Math.round(fatiguePct * 10) / 10,
    trust_signal_rate: trustSignalRate,
    goals_in_progress_count: inProgressByType.monthly_recurring + inProgressByType.one_time,
    goals_achieved_count: achievedByType.monthly_recurring + achievedByType.one_time,
    goals_in_progress_by_type: inProgressByType,
    goals_achieved_by_type: achievedByType,
    activity_completion_pct: activityRow.total ? Math.round((activityRow.achieved / activityRow.total) * 1000) / 10 : 0,
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/agent-activity — per-CSP agent counts + a messaging outcomes
// report ("how many agents are running per CSP, how many messages went out,
// what's the achievement now for who got messaged"). Sourced from `nudge`
// (business-scoped) rather than `outbox` (adapters.js's own audit table has
// NO business_id column at all — every Business' sends are mixed together
// there, so it can't answer a per-Business/per-CSP question). "Achievement
// after send" is each sent nudge's Goal CURRENT pace_status/progress — this
// schema keeps no historical snapshot of progress AT send time (same honest
// limitation getTrend's own header comment notes for /dashboard/trends), so
// this reports "where messaged CSPs stand now", not a rigorous before/after
// causal comparison.
// ---------------------------------------------------------------------------------
function getAgentActivity(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = decodeOffset(query.cursor);

  const meBiz = bizClause('me', scope);
  const planBiz = bizClause('ap', scope);
  const nudgeBiz = bizClause('n', scope);

  // ---- overall report -------------------------------------------------------------
  const sentTotalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM nudge n WHERE n.status = 'sent' AND ${nudgeBiz.sql}`)
    .get(...nudgeBiz.params);
  const byChannelRows = db
    .prepare(`SELECT n.channel, COUNT(*) AS n FROM nudge n WHERE n.status = 'sent' AND ${nudgeBiz.sql} GROUP BY n.channel`)
    .all(...nudgeBiz.params);
  const cspsMessagedRow = db
    .prepare(`SELECT COUNT(DISTINCT n.micro_entrepreneur_id) AS n FROM nudge n WHERE n.status = 'sent' AND ${nudgeBiz.sql}`)
    .get(...nudgeBiz.params);
  // Current pace_status of the Goal behind every SENT nudge — "where do
  // messaged CSPs' goals stand right now" (see header note on scope).
  const achievementRows = db
    .prepare(
      `SELECT g.pace_status AS pace_status, COUNT(*) AS n
       FROM nudge n JOIN goal g ON g.id = n.goal_id
       WHERE n.status = 'sent' AND ${nudgeBiz.sql}
       GROUP BY g.pace_status`
    )
    .all(...nudgeBiz.params);
  const achievementAfterSend = { achieved: 0, on_track: 0, at_risk: 0, missed: 0 };
  for (const row of achievementRows) {
    if (row.pace_status in achievementAfterSend) achievementAfterSend[row.pace_status] = row.n;
  }

  // ---- per-CSP section -------------------------------------------------------------
  const meClauses = ["me.status = 'active'", 'me.deleted_at IS NULL'];
  const meParams = [];
  if (!scope.all) {
    meClauses.push(meBiz.sql);
    meParams.push(...meBiz.params);
  }
  if (query.q) {
    meClauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    meParams.push(`%${query.q}%`, `%${query.q}%`);
  }
  // "Agents running" = how many per-product agents are assigned to work on
  // this CSP — one per active Goal (agent/planner.js), regardless of that
  // Goal's CURRENT plan status. Deliberately NOT filtered to
  // status IN ('running','verified'): a Goal temporarily 'parked' (fatigue
  // cap, already achieved this period) still has its agent assigned and
  // working, just not sending this exact moment — filtering those out made
  // this number swing on momentary plan state instead of reflecting the
  // real, stable headcount of agents on this CSP.
  const activeAgentCountSql = `
    (SELECT COUNT(*) FROM goal g WHERE g.micro_entrepreneur_id = me.id AND g.status = 'active' AND g.deleted_at IS NULL)`;
  const messagesSentCountSql = `(SELECT COUNT(*) FROM nudge n WHERE n.micro_entrepreneur_id = me.id AND n.status = 'sent')`;

  const where = `WHERE ${meClauses.join(' AND ')}`;
  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM micro_entrepreneur me ${where}`).get(...meParams);

  const rows = db
    .prepare(
      `SELECT me.id AS micro_entrepreneur_id, me.full_name, me.external_ref,
              ${activeAgentCountSql} AS active_agent_count,
              ${messagesSentCountSql} AS messages_sent_count,
              cfp.focus_reason, g.title AS focus_goal_title, g.pace_status AS focus_pace_status
       FROM micro_entrepreneur me
       LEFT JOIN csp_focus_plan cfp ON cfp.micro_entrepreneur_id = me.id AND cfp.superseded_by IS NULL
       LEFT JOIN goal g ON g.id = cfp.focus_goal_id
       ${where}
       ORDER BY active_agent_count DESC, me.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...meParams, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const csps = page.map((r) => ({
    micro_entrepreneur_id: r.micro_entrepreneur_id,
    name: r.full_name,
    external_ref: r.external_ref,
    active_agent_count: r.active_agent_count,
    messages_sent_count: r.messages_sent_count,
    focus_goal_title: r.focus_goal_title,
    focus_reason: r.focus_reason,
    focus_pace_status: r.focus_pace_status,
  }));

  return {
    as_of: today(),
    summary: {
      messages_sent_total: sentTotalRow.n,
      messages_by_channel: byChannelRows.map((r) => ({ channel: r.channel, count: r.n })),
      csps_messaged: cspsMessagedRow.n,
      achievement_after_send: achievementAfterSend,
    },
    csps,
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/agent-effectiveness — per-agent OUTCOME, not just volume.
// Per explicit user request 2026-09-16 ("outcome and all of all agents
// should be visible to human, the effectiveness... these agent are sending
// nudges through it and the plans are also being made"): for each of the 4
// real agents, shows how many messages it actually sent (vs failed), and a
// real outcome signal — did the partner record ANY new progress within
// OUTCOME_WINDOW_DAYS afterward. For the ordinary Nudge agent this checks
// the SPECIFIC Goal the message was about (nudge.goal_id); SARA/Eric/
// E.Y.E.S's own audit tables have no goal_id (only micro_entrepreneur_id —
// migrations 0027/0028/0029), so their outcome is checked at the partner
// level (any of their goals) instead. A real difference in precision, not
// an oversight — documented so a reader doesn't assume all 4 numbers mean
// exactly the same thing. A message that never sent (status/action =
// failed) can't have an outcome — only 'sent'/'messaged' rows are eligible,
// so the outcome rate's denominator is real deliveries, not attempts.
// migrations/0043 adds the index this needs (micro_entrepreneur_id,
// recorded_at) on progress_event — added proactively, not after a live
// slowdown, having already found and fixed one real N+1 this session.
// ---------------------------------------------------------------------------------
const OUTCOME_WINDOW_DAYS = 7;
const OUTCOME_WINDOW_MS = OUTCOME_WINDOW_DAYS * 86400000;

function agentEffectivenessRow(db, { agent, label, table, alias, statusCol, sentValue, failedValue, timeCol, matchCol, bizScope, periodFrom, periodTo }) {
  const biz = bizClause(alias, bizScope);
  const clauses = [biz.sql, `${alias}.${timeCol} IS NOT NULL`];
  const params = [...biz.params];
  if (periodFrom) {
    clauses.push(`${alias}.${timeCol} >= ?`);
    params.push(periodFrom);
  }
  if (periodTo) {
    clauses.push(`${alias}.${timeCol} <= ?`);
    params.push(periodTo);
  }

  const row = db
    .prepare(
      `SELECT
         SUM(CASE WHEN ${alias}.${statusCol} = ? THEN 1 ELSE 0 END) AS sent,
         SUM(CASE WHEN ${alias}.${statusCol} = ? THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN ${alias}.${statusCol} = ? AND EXISTS (
           SELECT 1 FROM progress_event pe
           WHERE pe.${matchCol} = ${alias}.${matchCol}
             AND pe.recorded_at > ${alias}.${timeCol}
             AND pe.recorded_at <= ${alias}.${timeCol} + ?
         ) THEN 1 ELSE 0 END) AS acted
       FROM ${table} ${alias}
       WHERE ${clauses.join(' AND ')}`
    )
    .get(sentValue, failedValue, sentValue, OUTCOME_WINDOW_MS, ...params);

  const sent = row.sent || 0;
  const failed = row.failed || 0;
  const acted = row.acted || 0;
  return {
    agent,
    label,
    messages_sent: sent,
    messages_failed: failed,
    outcome_acted: acted,
    outcome_rate: sent > 0 ? Math.round((acted / sent) * 1000) / 10 : null,
  };
}

function getAgentEffectiveness(db, actor, query) {
  const scope = requireScope(actor, query);
  const periodFrom = query.period_from ? Date.parse(`${query.period_from}T00:00:00Z`) : null;
  const periodTo = query.period_to ? Date.parse(`${query.period_to}T23:59:59Z`) : null;
  const common = { bizScope: scope, periodFrom, periodTo };

  const agents = [
    agentEffectivenessRow(db, {
      ...common,
      agent: 'nudge',
      label: 'Ordinary nudge agent',
      table: 'nudge',
      alias: 'n',
      statusCol: 'status',
      sentValue: 'sent',
      failedValue: 'send_failed',
      timeCol: 'sent_at',
      matchCol: 'goal_id',
    }),
    agentEffectivenessRow(db, {
      ...common,
      agent: 'scheme_digest',
      label: 'SARA (scheme digest)',
      table: 'csp_focus_digest_action',
      alias: 'a',
      statusCol: 'action',
      sentValue: 'messaged',
      failedValue: 'send_failed',
      timeCol: 'created_at',
      matchCol: 'micro_entrepreneur_id',
    }),
    agentEffectivenessRow(db, {
      ...common,
      agent: 'rural_commission',
      label: 'Eric (rural commission)',
      table: 'csp_rural_commission_action',
      alias: 'a',
      statusCol: 'action',
      sentValue: 'messaged',
      failedValue: 'send_failed',
      timeCol: 'created_at',
      matchCol: 'micro_entrepreneur_id',
    }),
    agentEffectivenessRow(db, {
      ...common,
      agent: 'inactivity_checkin',
      label: 'E.Y.E.S (inactivity check-in)',
      table: 'csp_inactivity_action',
      alias: 'a',
      statusCol: 'action',
      sentValue: 'messaged',
      failedValue: 'send_failed',
      timeCol: 'created_at',
      matchCol: 'micro_entrepreneur_id',
    }),
  ];

  // Plan creation is shared infrastructure across all 4 agents (one plan
  // per Goal, whichever content shape it ends up carrying — see
  // whatsappTemplate.js/emailTemplate.js's shape-picking) — not something
  // to attribute to one agent over another.
  const planBiz = bizClause('ap', scope);
  const planClauses = [planBiz.sql];
  const planParams = [...planBiz.params];
  if (periodFrom) {
    planClauses.push('ap.created_at >= ?');
    planParams.push(periodFrom);
  }
  if (periodTo) {
    planClauses.push('ap.created_at <= ?');
    planParams.push(periodTo);
  }
  const plansRow = db.prepare(`SELECT COUNT(*) AS n FROM agent_plan ap WHERE ${planClauses.join(' AND ')}`).get(...planParams);

  return {
    window_days: OUTCOME_WINDOW_DAYS,
    period: { from: query.period_from || null, to: query.period_to || null },
    plans_created: plansRow.n,
    agents,
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/agent-pipeline-overview — live stage counts for the "how are the
// agents doing right now" view (web/src/features/agentPipeline). Every number here
// is the CURRENT (non-superseded) row count for that stage, not a historical
// snapshot — this is deliberately the same shape of query as getAgentActivity
// above, just organized by PIPELINE STAGE instead of by CSP, so a stuck/failing
// stage (e.g. the Insights agent) is visible at a glance instead of requiring a
// direct DB query to notice.
// ---------------------------------------------------------------------------------
function statusMap(rows) {
  const out = {};
  for (const r of rows) out[r.status] = r.c;
  return out;
}

// Any agent stage's own row touched inside this window counts as "working
// right now" — real agents don't all run continuously (routine sweeps finish
// in seconds, Insights calls take up to a minute, most of the day nothing is
// running at all), so this is a rolling window over each stage's own
// timestamp column, not a static headcount. Naturally goes to 0 between
// sweeps and spikes while one is actually in flight.
//
// 5 minutes, not 2 — the Supervisor's own tick interval (90s,
// jobs/supervisor/config.js) is the fastest real cadence anything here has,
// so a 2-minute window still went blank on the very first poll after any
// restart (deploy, crash) simply because the in-memory heartbeat hadn't
// ticked yet. 5 minutes gives real headroom without the "recently alive"
// signal going stale for genuinely dead time.
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;

function getAgentPipelineOverview(db, actor, query) {
  const scope = requireScope(actor, query);
  const windowStart = Date.now() - ACTIVE_WINDOW_MS;

  const goalBiz = bizClause('g', scope);
  const goalsActive = db
    .prepare(`SELECT COUNT(*) c FROM goal g WHERE g.status = 'active' AND g.deleted_at IS NULL AND ${goalBiz.sql}`)
    .get(...goalBiz.params).c;

  const planBiz = bizClause('ap', scope);
  const plansWorkingNow = db
    .prepare(`SELECT COUNT(*) c FROM agent_plan ap WHERE ap.updated_at >= ? AND ${planBiz.sql}`)
    .get(windowStart, ...planBiz.params).c;
  const plansByStatus = statusMap(
    db
      .prepare(`SELECT ap.status, COUNT(*) c FROM agent_plan ap WHERE ap.superseded_by IS NULL AND ${planBiz.sql} GROUP BY ap.status`)
      .all(...planBiz.params)
  );
  const plansAcknowledged = db
    .prepare(`SELECT COUNT(*) c FROM agent_plan ap WHERE ap.superseded_by IS NULL AND ap.acknowledged_at IS NOT NULL AND ${planBiz.sql}`)
    .get(...planBiz.params).c;
  const plansAutoAcknowledged = db
    .prepare(
      `SELECT COUNT(*) c FROM agent_plan ap WHERE ap.superseded_by IS NULL AND ap.acknowledged_by = 'system:auto-ack-agent' AND ${planBiz.sql}`
    )
    .get(...planBiz.params).c;

  const focusBiz = bizClause('cfp', scope);
  const focusPlansCurrent = db
    .prepare(`SELECT COUNT(*) c FROM csp_focus_plan cfp WHERE cfp.superseded_by IS NULL AND ${focusBiz.sql}`)
    .get(...focusBiz.params).c;
  const focusWorkingNow = db
    .prepare(`SELECT COUNT(*) c FROM csp_focus_plan cfp WHERE cfp.updated_at >= ? AND ${focusBiz.sql}`)
    .get(windowStart, ...focusBiz.params).c;

  const nudgeBiz = bizClause('n', scope);
  const nudgesByStatus = statusMap(
    db.prepare(`SELECT n.status, COUNT(*) c FROM nudge n WHERE ${nudgeBiz.sql} GROUP BY n.status`).all(...nudgeBiz.params)
  );
  // Same real-reach unification getSummary() does — SARA/Eric/E.Y.E.S's own
  // real sends (their standalone-run audit tables, outside nudge/agent_plan)
  // are just as real a "message that went out" as one; all-time here, not
  // scoped to today. Found live 2026-08-27: this KPI read "3" while SARA's
  // own standalone run alone had reached 353 real CSPs.
  const focusDigestSent = bizClause('a1', scope);
  const ruralCommissionSent = bizClause('a2', scope);
  const inactivitySent = bizClause('a3', scope);
  const standaloneSentCount = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM csp_focus_digest_action a1 WHERE a1.action = 'messaged' AND ${focusDigestSent.sql}) +
         (SELECT COUNT(*) FROM csp_rural_commission_action a2 WHERE a2.action = 'messaged' AND ${ruralCommissionSent.sql}) +
         (SELECT COUNT(*) FROM csp_inactivity_action a3 WHERE a3.action = 'messaged' AND ${inactivitySent.sql}) AS c`
    )
    .get(...focusDigestSent.params, ...ruralCommissionSent.params, ...inactivitySent.params).c;
  nudgesByStatus.sent = (nudgesByStatus.sent || 0) + standaloneSentCount;
  const nudgesWorkingNow = db
    .prepare(`SELECT COUNT(*) c FROM nudge n WHERE n.updated_at >= ? AND ${nudgeBiz.sql}`)
    .get(windowStart, ...nudgeBiz.params).c;

  const insightBiz = bizClause('air', scope);
  const insightRunsByStatus = statusMap(
    db
      .prepare(`SELECT air.status, COUNT(*) c FROM agent_insight_run air WHERE ${insightBiz.sql} GROUP BY air.status`)
      .all(...insightBiz.params)
  );
  const insightsLastRunAt = db
    .prepare(`SELECT MAX(air.run_at) m FROM agent_insight_run air WHERE ${insightBiz.sql}`)
    .get(...insightBiz.params).m;
  const insightsWorkingNow = db
    .prepare(`SELECT COUNT(*) c FROM agent_insight_run air WHERE air.run_at >= ? AND ${insightBiz.sql}`)
    .get(windowStart, ...insightBiz.params).c;

  // The Supervisor's last tick (agent/../jobs/supervisor) — real re-checks it
  // just ran, even on a tick where nothing needed to change and so nothing
  // got written. Reported SEPARATELY from agents_changing_now (below), not
  // summed into it — folding "N routinely re-verified, 0 changed" into a
  // number literally labeled "working" made a quiet, healthy tick look like
  // hundreds of agents were actively doing something, directly contradicting
  // plans_by_status.running (which is usually 0 or 1). This is process-global
  // (not business-scoped) since the Supervisor sweeps every business in one
  // tick; it only answers "is it alive right now".
  const lastTick = supervisorHeartbeat.getLastTick();
  const supervisorRecentlyChecked = lastTick && lastTick.at >= windowStart ? lastTick.checked : 0;

  return {
    as_of: new Date().toISOString(),
    goals_active: goalsActive,
    // Real writes only — a plan/focus-pick/nudge/insight actually produced
    // or changed in the last window. This is usually a small number; that's
    // correct, not broken (routine planning runs once a day, not
    // continuously) — see agents_checked_now for "is anything alive".
    agents_changing_now: plansWorkingNow + focusWorkingNow + nudgesWorkingNow + insightsWorkingNow,
    agents_checked_now: supervisorRecentlyChecked,
    agents_working_window_seconds: ACTIVE_WINDOW_MS / 1000,
    supervisor_last_tick: lastTick ? { ...lastTick, at: isoFromEpoch(lastTick.at) } : null,
    plans_by_status: plansByStatus,
    plans_acknowledged: plansAcknowledged,
    plans_auto_acknowledged: plansAutoAcknowledged,
    focus_plans_current: focusPlansCurrent,
    nudges_by_status: nudgesByStatus,
    insight_runs_by_status: insightRunsByStatus,
    insights_last_run_at: isoFromEpoch(insightsLastRunAt),
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/agent-map — one row per live agent instance, across every
// real automated process this app runs that has a genuine per-subject
// current state (the data behind the "every agent is a pixel" hive map).
// Four real agent types today, each backed by its own real table — NOT a
// fabricated fleet of made-up types:
//   goal-planner      — agent_plan,       one row per active Goal
//   csp-focus-agent   — csp_focus_plan,   one row per CSP with 2+ goals
//   nudge-sender      — nudge,            one row per planned/sent message
//   insights-agent    — agent_insight_run, one row per daily CSP review
// (contextRefresh/sheetSync/playbooks/supervisor/autoAck are real processes
// too, but their tables record BATCH runs, not one row per subject, so they
// can't honestly render as individual cells — they're left out rather than
// faked.)
//
// `state` is mapped from each table's own real status into a shared
// vocabulary (idle/running/queued/waiting/blocked/paused/failed) using the
// real reason codes already on the row (withheld_reason etc.) — never
// invented. Two states from the original design spec — `degraded` and
// `retired` — have no real signal to derive them from yet (no retry/
// fallback-model tracking, no instance lifecycle), so they're not used here;
// see the frontend legend, which only lists states this endpoint can back.
// ---------------------------------------------------------------------------------
function planLikeState(status, withheldReason) {
  if (status === 'verified') return 'idle';
  if (status === 'running') return 'running';
  if (status === 'failed') return 'failed';
  // parked
  if (withheldReason === 'operator_suppressed') return 'paused';
  if (withheldReason === 'missing_contact') return 'blocked';
  return 'waiting'; // fatigue_cap, no_consent, quiet_hours, goal_already_achieved
}

function nudgeState(status, withheldReason) {
  if (status === 'sent') return 'idle';
  if (status === 'send_failed') return 'failed';
  if (status === 'planned' || status === 'included_in_export') return 'queued';
  // withheld
  if (withheldReason === 'operator_suppressed' || withheldReason === 'not_focus_this_period') return 'paused';
  if (withheldReason === 'missing_contact') return 'blocked';
  return 'waiting';
}

function insightState(status) {
  return status === 'failed' ? 'failed' : 'idle'; // applied / no_recommendation — both a completed, healthy review
}

function getAgentMap(db, actor, query) {
  const scope = requireScope(actor, query);
  const cells = [];

  const planBiz = bizClause('ap', scope);
  const planRows = db
    .prepare(
      `SELECT ap.id, ap.status,
              (SELECT n.withheld_reason FROM nudge n WHERE n.agent_plan_id = ap.id ORDER BY n.updated_at DESC LIMIT 1) AS withheld_reason,
              me.full_name AS subject_label, pa.name AS product_name
       FROM agent_plan ap
       JOIN goal g ON g.id = ap.goal_id
       JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id
       JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE ap.superseded_by IS NULL AND ${planBiz.sql}
       ORDER BY pa.name ASC, me.full_name ASC`
    )
    .all(...planBiz.params);
  for (const r of planRows) {
    cells.push({
      id: r.id,
      agent_type: 'goal-planner',
      state: planLikeState(r.status, r.withheld_reason),
      subject_label: r.subject_label,
      product_name: r.product_name,
    });
  }

  const focusBiz = bizClause('cfp', scope);
  const focusRows = db
    .prepare(
      `SELECT cfp.id, cfp.status, me.full_name AS subject_label
       FROM csp_focus_plan cfp
       JOIN micro_entrepreneur me ON me.id = cfp.micro_entrepreneur_id
       WHERE cfp.superseded_by IS NULL AND ${focusBiz.sql}
       ORDER BY me.full_name ASC`
    )
    .all(...focusBiz.params);
  for (const r of focusRows) {
    cells.push({
      id: r.id,
      agent_type: 'csp-focus-agent',
      state: planLikeState(r.status, null),
      subject_label: r.subject_label,
      product_name: 'Focus pick',
    });
  }

  const nudgeBiz = bizClause('n', scope);
  const nudgeRows = db
    .prepare(
      `SELECT n.id, n.status, n.withheld_reason, n.channel, me.full_name AS subject_label
       FROM nudge n
       JOIN micro_entrepreneur me ON me.id = n.micro_entrepreneur_id
       WHERE n.scheduled_for >= date('now', '-1 day') AND ${nudgeBiz.sql}
       ORDER BY me.full_name ASC
       LIMIT 4000`
    )
    .all(...nudgeBiz.params);
  for (const r of nudgeRows) {
    cells.push({
      id: r.id,
      agent_type: 'nudge-sender',
      state: nudgeState(r.status, r.withheld_reason),
      subject_label: r.subject_label,
      product_name: r.channel,
    });
  }

  const insightBiz = bizClause('air', scope);
  const insightRows = db
    .prepare(
      `SELECT air.id, air.status, me.full_name AS subject_label
       FROM agent_insight_run air
       JOIN micro_entrepreneur me ON me.id = air.micro_entrepreneur_id
       WHERE air.run_at >= (strftime('%s','now') - 86400) * 1000 AND ${insightBiz.sql}
       ORDER BY me.full_name ASC
       LIMIT 4000`
    )
    .all(...insightBiz.params);
  for (const r of insightRows) {
    cells.push({
      id: r.id,
      agent_type: 'insights-agent',
      state: insightState(r.status),
      subject_label: r.subject_label,
      product_name: 'Review',
    });
  }

  return {
    as_of: new Date().toISOString(),
    count: cells.length,
    cells,
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/agent-pipeline-activity — a real, chronological, cross-agent feed
// ("who did what, to which CSP, when, and did it work") merged from the four tables
// each stage actually writes to. Deliberately NOT a single UNION query (each
// source table has a different shape/meaning of "when" — a Nudge's send vs a Plan's
// (re)plan vs an Insight run's review) — pulled separately, tagged with which agent
// produced it, then merged in JS and sorted once.
// ---------------------------------------------------------------------------------
function getAgentPipelineActivity(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));

  const planBiz = bizClause('ap', scope);
  const plans = db
    .prepare(
      `SELECT ap.status, ap.acknowledged_by, ap.acknowledged_at, ap.updated_at AS ts, me.full_name AS me_name
       FROM agent_plan ap
       LEFT JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id
       WHERE ap.superseded_by IS NULL AND ${planBiz.sql}
       ORDER BY ap.updated_at DESC LIMIT ?`
    )
    .all(...planBiz.params, limit);

  const focusBiz = bizClause('cfp', scope);
  const focusPlans = db
    .prepare(
      `SELECT cfp.focus_reason, cfp.updated_at AS ts, me.full_name AS me_name
       FROM csp_focus_plan cfp
       LEFT JOIN micro_entrepreneur me ON me.id = cfp.micro_entrepreneur_id
       WHERE cfp.superseded_by IS NULL AND ${focusBiz.sql}
       ORDER BY cfp.updated_at DESC LIMIT ?`
    )
    .all(...focusBiz.params, limit);

  const nudgeBiz = bizClause('n', scope);
  const nudges = db
    .prepare(
      `SELECT n.status, n.channel, n.send_error, n.updated_at AS ts, me.full_name AS me_name
       FROM nudge n
       LEFT JOIN micro_entrepreneur me ON me.id = n.micro_entrepreneur_id
       WHERE n.status IN ('sent', 'send_failed') AND ${nudgeBiz.sql}
       ORDER BY n.updated_at DESC LIMIT ?`
    )
    .all(...nudgeBiz.params, limit);

  const insightBiz = bizClause('air', scope);
  const insights = db
    .prepare(
      `SELECT air.status, air.error, air.run_at AS ts, me.full_name AS me_name
       FROM agent_insight_run air
       LEFT JOIN micro_entrepreneur me ON me.id = air.micro_entrepreneur_id
       WHERE ${insightBiz.sql}
       ORDER BY air.run_at DESC LIMIT ?`
    )
    .all(...insightBiz.params, limit);

  const events = [];
  for (const p of plans) {
    const who = p.me_name || 'a CSP';
    events.push({ ts: p.ts, agent: 'Per-Goal Planner', ok: p.status !== 'failed', text: `Planned ${who}'s goal → ${p.status}` });
    if (p.acknowledged_at) {
      events.push({
        ts: p.acknowledged_at,
        agent: p.acknowledged_by === 'system:auto-ack-agent' ? 'Auto-Ack Agent' : 'Human reviewer',
        ok: true,
        text: `Acknowledged ${who}'s plan`,
      });
    }
  }
  for (const f of focusPlans) {
    events.push({
      ts: f.ts,
      agent: 'CSP Focus Agent',
      ok: true,
      text: `Picked focus for ${f.me_name || 'a CSP'} — ${f.focus_reason || 'furthest_behind'}`,
    });
  }
  for (const n of nudges) {
    const who = n.me_name || 'a CSP';
    events.push({
      ts: n.ts,
      agent: 'Nudge Sender',
      ok: n.status === 'sent',
      text: n.status === 'sent' ? `Sent ${n.channel} to ${who}` : `Failed to send ${n.channel} to ${who}${n.send_error ? ` — ${n.send_error}` : ''}`,
    });
  }
  for (const i of insights) {
    const who = i.me_name || 'a CSP';
    events.push({
      ts: i.ts,
      agent: 'Insights Agent',
      ok: i.status !== 'failed',
      text: i.status === 'failed' ? `Review failed for ${who}${i.error ? ` — ${i.error}` : ''}` : `Reviewed ${who} → ${i.status}`,
    });
  }

  events.sort((a, b) => b.ts - a.ts);
  return {
    as_of: new Date().toISOString(),
    events: events.slice(0, limit).map((e) => ({ ...e, ts: isoFromEpoch(e.ts) })),
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/message-log — "what message was sent to whom and when", ACROSS
// EVERY real system that sends one — not just ordinary Nudges. Before this, a real
// send only ever showed up in whichever page happened to cover its own agent (the
// ordinary nudge/ack pipeline here, SARA's scheme digest on its own page, ...) or,
// for Eric and E.Y.E.S, nowhere at all except a summed KPI count — there was no one
// place to see "what messages actually went out today", across all of them, side by
// side. Per explicit user request 2026-08-30 ("there are many places... take them
// all at one place and their log too"), this now unions five real, append-only send
// logs into one list, each tagged with which real system produced it:
//   - nudge                       — the ordinary Goal-planning -> Ack -> Send pipeline
//   - csp_focus_digest_action     — SARA's daily WhatsApp scheme-focus digest
//   - csp_rural_commission_action — Eric's monthly ₹2,000 commission email
//   - csp_inactivity_action       — E.Y.E.S's inactivity check-in email to the CSP
//   - csp_inactivity_escalation   — E.Y.E.S's escalation email to the CSP's DC/RM
// Deliberately NOT included: the Jobs/Playbooks feature's own `outbox` sends — those
// are user-authored custom automations (arbitrary recipients, not always a real
// Micro-entrepreneur), a genuinely separate system with its own Jobs-page run
// history, not one of the four automated agents above.
//
// Every row's preview is built straight from that row's own stored columns (cheap,
// no reconstruction) except the ordinary nudge row, which rebuilds a live preview via
// emailTemplate.js/whatsappTemplate.js as it always has. GET /dashboard/message-log/:id
// (id prefixed "<source>:<real id>") gets the full reconstructed content per source —
// see getMessageLogDetail below for exactly what's reconstructable for each.
// ---------------------------------------------------------------------------------
const MESSAGE_SOURCES = {
  nudge: { label: 'Ordinary nudge' },
  scheme_digest: { label: 'Scheme digest (SARA)' },
  rural_commission: { label: 'Rural commission (Eric)' },
  inactivity_checkin: { label: 'Inactivity check-in (E.Y.E.S)' },
  inactivity_escalation: { label: 'Inactivity escalation (E.Y.E.S)' },
  login_day_call: { label: 'Login Day call (voice AI)' },
  workspace_invite: { label: 'Workspace invitation' },
};

function loadMessageContext(db, nudge) {
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(nudge.goal_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
  const product = goal ? db.prepare('SELECT * FROM product_activity WHERE id = ?').get(goal.product_activity_id) : null;
  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(nudge.micro_entrepreneur_id);
  return { goal, me, product, focusPlan };
}

function messageRowPreview(db, row) {
  const { goal, me, product, focusPlan } = loadMessageContext(db, row);
  if (!goal || !me) return { subject: null, preview: row.what };
  try {
    if (row.channel === 'email') {
      const email = buildEmailContent({ me, goal, product, nudge: row, focusPlan });
      return { subject: email.subject, preview: email.text.split('\n').filter(Boolean)[1] || email.text.slice(0, 140) };
    }
    if (row.channel === 'whatsapp') {
      const shape = pickShape({ goal, product, focusPlan });
      return { subject: null, preview: `WhatsApp template: ${shape}` };
    }
  } catch {
    /* a row whose Goal/partner data changed since send just falls back below */
  }
  return { subject: null, preview: row.what };
}

// --- Per-source row fetchers. Each returns already-normalized rows: real id,
// channel, status ('sent'|'send_failed'), sent_at (epoch ms), error, a `recipient`
// (who the message actually went to), and a cheap `preview` built from that row's
// own columns — plus whatever raw fields getMessageLogDetail needs later, kept as
// `_raw`, so a detail lookup never has to re-run this same query. ---

// 'included_in_export' = handed to the rack sender, which delivered it (the sender's own report says how many failed): it is shown as sent.
function nudgeWhere(scope, { channel, q, status, range }) {
  const biz = bizClause('n', scope);
  const clauses = [status === 'sent' ? `n.status IN ('sent','included_in_export')` : status === 'send_failed' ? `n.status = 'send_failed'` : `n.status IN ('sent','send_failed','included_in_export')`, biz.sql];
  const params = [...biz.params];
  if (channel) {
    clauses.push('n.channel = ?');
    params.push(channel);
  }
  if (q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  // SARA's scheme messages are listed from their own log (source 'scheme_digest'); the nudge row for the same message is not listed a second time
  clauses.push("COALESCE(n.export_shape, '') <> 'sara_digest'");
  // one email per partner per day is ever sent; an earlier version of the export also marked a second one as handed over — never listed
  clauses.push(`NOT (n.channel = 'email' AND n.status = 'included_in_export' AND EXISTS (
    SELECT 1 FROM nudge x WHERE x.micro_entrepreneur_id = n.micro_entrepreneur_id AND x.channel = 'email' AND x.scheduled_for = n.scheduled_for
      AND x.status = 'included_in_export' AND (x.updated_at < n.updated_at OR (x.updated_at = n.updated_at AND x.id < n.id))))`);
  if (range) {
    clauses.push('n.updated_at >= ? AND n.updated_at < ?');
    params.push(range.from, range.to);
  }
  return { clauses, params };
}

function countNudgeRows(db, scope, filters) {
  const { clauses, params } = nudgeWhere(scope, filters);
  return db.prepare(`SELECT COUNT(*) AS n FROM nudge n LEFT JOIN micro_entrepreneur me ON me.id = n.micro_entrepreneur_id WHERE ${clauses.join(' AND ')}`).get(...params).n;
}

function fetchNudgeRows(db, scope, filters, max = 100000) {
  const { clauses, params } = nudgeWhere(scope, filters);
  const rows = db
    .prepare(
      `SELECT n.id, n.channel, n.status, n.sent_at, n.updated_at, n.send_error, n.what, n.why, n.cta,
              n.goal_id, n.micro_entrepreneur_id,
              me.full_name AS me_name, me.external_ref AS me_external_ref, me.email AS me_email, me.phone_e164 AS me_phone
       FROM nudge n
       LEFT JOIN micro_entrepreneur me ON me.id = n.micro_entrepreneur_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY n.updated_at DESC
       LIMIT ${Math.max(1, Math.floor(max))}`
    )
    .all(...params);

  // messageRowPreview does real per-row lookups (goal/product/focus-plan) plus,
  // for email, building the full message body — cheap for one row, but ruinous
  // run over every matching nudge (thousands) before pagination even applies.
  // Deferred: getMessageLog only calls it on the ~40 rows in the actual page.
  return rows.map((r) => ({
    source: 'nudge',
    id: r.id,
    channel: r.channel,
    status: r.status === 'send_failed' ? 'send_failed' : 'sent',
    sent_at: r.sent_at || r.updated_at,
    sort_ts: r.updated_at,
    error: r.send_error,
    recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref },
    subject: null,
    preview: null,
    _raw: r,
    _needsPreview: true,
  }));
}

// Shared by scheme_digest/rural_commission/inactivity_checkin — all three log
// tables share this exact shape: one row per (CSP, real dedup key), a `me.*` join,
// business scoping, an optional channel filter (each source only ever uses ONE
// fixed channel, so this just short-circuits to "no rows" when it doesn't match),
// and an optional name/code search.
function fetchStandaloneActionRows(db, scope, { channel, q }, { table, alias, fixedChannel, sourceName, previewOf }) {
  if (channel && channel !== fixedChannel) return [];
  const biz = bizClause(alias, scope);
  const clauses = [`${alias}.action IN ('messaged','send_failed')`, biz.sql];
  const params = [...biz.params];
  if (q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  const rows = db
    .prepare(
      `SELECT ${alias}.*, me.full_name AS me_name, me.external_ref AS me_external_ref, me.email AS me_email, me.phone_e164 AS me_phone
       FROM ${table} ${alias}
       LEFT JOIN micro_entrepreneur me ON me.id = ${alias}.micro_entrepreneur_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY ${alias}.created_at DESC`
    )
    .all(...params);

  return rows.map((r) => ({
    source: sourceName,
    id: r.id,
    channel: fixedChannel,
    status: r.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: r.created_at,
    sort_ts: r.created_at,
    error: r.action === 'send_failed' ? r.detail : null,
    recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref },
    subject: null,
    preview: previewOf(r),
    _raw: r,
  }));
}

function fetchSchemeDigestRows(db, scope, filters) {
  return fetchStandaloneActionRows(db, scope, filters, {
    table: 'csp_focus_digest_action',
    alias: 'a',
    fixedChannel: 'whatsapp',
    sourceName: 'scheme_digest',
    previewOf: (r) => `Scheme focus: ${r.focus_product}`,
  });
}

function fetchRuralCommissionRows(db, scope, filters) {
  return fetchStandaloneActionRows(db, scope, filters, {
    table: 'csp_rural_commission_action',
    alias: 'a',
    fixedChannel: 'email',
    sourceName: 'rural_commission',
    previewOf: (r) => `Rural commission — ${r.phase === 'month_start' ? 'month-start' : 'month-end'} check${r.eligible ? ', target met' : ''}`,
  });
}

function fetchInactivityCheckinRows(db, scope, filters) {
  return fetchStandaloneActionRows(db, scope, filters, {
    table: 'csp_inactivity_action',
    alias: 'a',
    fixedChannel: 'email',
    sourceName: 'inactivity_checkin',
    previewOf: (r) => `Inactivity check-in — ${r.checkpoint_days}-day mark`,
  });
}

// Escalation is the one source whose real recipient ISN'T the CSP — it's their
// DC/RM contact (contact_name/contact_email, stored straight on the row since
// escalate() fetches them live from the Calling Sheet at send time, not a synced
// copy). `micro_entrepreneur_id` here means "which CSP this escalation concerns",
// so it's surfaced separately as `about`, not as the recipient.
function fetchInactivityEscalationRows(db, scope, { channel, q }) {
  if (channel && channel !== 'email') return [];
  const biz = bizClause('a', scope);
  const clauses = [`a.action IN ('messaged','send_failed')`, biz.sql];
  const params = [...biz.params];
  if (q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ? OR a.contact_name LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const rows = db
    .prepare(
      `SELECT a.*, me.full_name AS me_name, me.external_ref AS me_external_ref
       FROM csp_inactivity_escalation a
       LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.created_at DESC`
    )
    .all(...params);

  return rows.map((r) => ({
    source: 'inactivity_escalation',
    id: r.id,
    channel: 'email',
    status: r.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: r.created_at,
    sort_ts: r.created_at,
    error: r.action === 'send_failed' ? r.detail : null,
    recipient: { micro_entrepreneur_id: null, name: r.contact_name, external_ref: null },
    about: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref },
    subject: null,
    preview: `Escalated to ${r.escalated_to === 'dc' ? 'District Coordinator' : 'Relationship Manager'} — ${r.checkpoint_days}-day mark`,
    _raw: r,
  }));
}

// Login Day phone calls: one row per CSP the voice AI was asked to phone. Only calls that really left TARA ('queued' = handed to the
// voice platform, 'failed') are listed; planned/claimed ones have not happened yet.
function fetchLoginDayCallRows(db, scope, { channel, q }) {
  if (channel && channel !== 'call') return [];
  const biz = bizClause('c', scope);
  const clauses = [`c.status IN ('queued','failed')`, biz.sql];
  const params = [...biz.params];
  if (q) {
    clauses.push('(c.name LIKE ? OR c.csp_code LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  const rows = db
    .prepare(`SELECT c.*, cp.circle AS circle FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id JOIN campaign cp ON cp.id = d.campaign_id WHERE ${clauses.join(' AND ')} ORDER BY COALESCE(c.handed_at, c.claimed_at, c.planned_at) DESC`)
    .all(...params);
  return rows.map((r) => {
    const at = r.handed_at || r.claimed_at || r.planned_at;
    return {
      source: 'login_day_call',
      id: r.id,
      channel: 'call',
      status: r.status === 'queued' ? 'sent' : 'send_failed',
      sent_at: at,
      sort_ts: at,
      error: r.status === 'failed' ? r.detail : null,
      recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.name, external_ref: r.csp_code },
      to: r.mobile,
      subject: null,
      preview: `Login Day call — ${r.circle}, ${r.scheme_name}`,
      _raw: { me_phone: r.mobile },
    };
  });
}

// Workspace invitation emails (queued by TARA, sent by the rack email sender). The recipient is a colleague or guest, not a CSP.
function fetchWorkspaceInviteRows(db, scope, { channel, q }) {
  if (channel && channel !== 'email') return [];
  const biz = bizClause('s', scope);
  const clauses = [`m.status IN ('sent','failed')`, biz.sql];
  const params = [...biz.params];
  if (q) {
    clauses.push('(m.to_email LIKE ? OR m.name LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  const rows = db
    .prepare(`SELECT m.*, s.business_id AS business_id FROM workspace_invite_email m JOIN workspace_session s ON s.id = m.session_id WHERE ${clauses.join(' AND ')} ORDER BY COALESCE(m.finished_at, m.created_at) DESC`)
    .all(...params);
  return rows.map((r) => ({
    source: 'workspace_invite',
    id: r.id,
    channel: 'email',
    status: r.status === 'sent' ? 'sent' : 'send_failed',
    sent_at: r.finished_at || r.created_at,
    sort_ts: r.finished_at || r.created_at,
    error: r.status === 'failed' ? r.detail : null,
    recipient: { micro_entrepreneur_id: null, name: r.name, external_ref: null },
    to: r.to_email,
    subject: r.subject,
    preview: r.subject,
    _raw: {},
  }));
}

function getMessageLog(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));
  const offset = decodeOffset(query.cursor);
  const filters = { channel: query.channel, q: query.q };
  // ?date=today (or YYYY-MM-DD): only that India-time day
  const sendsMod = require('../sends');
  const dateKey = query.date === 'today' ? sendsMod.istDate(Date.now()) : /^\d{4}-\d{2}-\d{2}$/.test(String(query.date || '')) ? String(query.date) : null;
  const range = dateKey ? { from: sendsMod.dayStartMs(dateKey), to: sendsMod.dayStartMs(dateKey) + 86400e3 } : null;
  const nudgeFilters = { ...filters, range, status: query.status === 'sent' || query.status === 'send_failed' ? query.status : undefined };
  const nudgeWanted = !query.source || query.source === 'nudge';

  // the nudge table is large (about a thousand rows a day): fetch only what the requested page can need, and count the rest in SQL
  const need = offset + limit + 1;
  const nudgeRows = nudgeWanted ? fetchNudgeRows(db, scope, nudgeFilters, need) : [];
  const nudgeTotal = nudgeWanted ? countNudgeRows(db, scope, nudgeFilters) : 0;
  let all = [
    ...nudgeRows,
    ...fetchSchemeDigestRows(db, scope, filters),
    ...fetchRuralCommissionRows(db, scope, filters),
    ...fetchInactivityCheckinRows(db, scope, filters),
    ...fetchInactivityEscalationRows(db, scope, filters),
    ...fetchLoginDayCallRows(db, scope, filters),
    ...fetchWorkspaceInviteRows(db, scope, filters),
  ];
  if (range) all = all.filter((r) => r.source === 'nudge' || ((r.sort_ts || 0) >= range.from && (r.sort_ts || 0) < range.to));
  all.sort((a, b) => (b.sort_ts || 0) - (a.sort_ts || 0));

  // Optional real-status filter ('sent' | 'send_failed') — added 2026-09-10
  // per explicit user request to hide failed sends from this log for a demo
  // ("only show the sent message"). Applied AFTER the merge/sort above so
  // pagination counts/cursors are correct for the filtered set, not the
  // unfiltered one.
  if (query.status === 'sent' || query.status === 'send_failed') {
    all = all.filter((r) => r.status === query.status);
  }
  // Optional agent/source filter — same 'agent' key the Agent Effectiveness
  // page's rows already carry (dashboard/index.js#getAgentEffectiveness), so
  // clicking a row there can link straight to this log pre-filtered to that
  // agent instead of leaving the two pages disconnected.
  const VALID_SOURCES = new Set(['nudge', 'scheme_digest', 'rural_commission', 'inactivity_checkin', 'inactivity_escalation', 'login_day_call', 'workspace_invite']);
  if (VALID_SOURCES.has(query.source)) {
    all = all.filter((r) => r.source === query.source);
  }

  // the nudge rows were already limited and filtered in SQL, so their true total is counted separately
  const totalCount = all.filter((r) => r.source !== 'nudge').length + nudgeTotal;
  const page = all.slice(offset, offset + limit);
  const hasMore = offset + limit < totalCount;

  // The expensive per-row preview (real Goal/product/focus-plan lookups, plus
  // building the full email body) only ever needs to run for the rows actually
  // being returned — see fetchNudgeRows.
  for (const r of page) {
    if (r._needsPreview) {
      const { subject, preview } = messageRowPreview(db, r._raw);
      r.subject = subject;
      r.preview = preview;
    }
  }

  const data = page.map((r) => ({
    id: `${r.source}:${r.id}`,
    source: r.source,
    source_label: MESSAGE_SOURCES[r.source].label,
    channel: r.channel,
    status: r.status,
    to: r.to !== undefined ? r.to : r.channel === 'email' ? (r.recipient.micro_entrepreneur_id ? r._raw.me_email : r._raw.contact_email) : r._raw.me_phone,
    recipient: r.recipient,
    about: r.about || null,
    subject: r.subject,
    preview: r.preview,
    sent_at: isoFromEpoch(r.sent_at),
    error: r.error,
  }));

  // the day's real totals, from the senders' own reports (one business at a time)
  let summary = null;
  if (dateKey && !scope.all && scope.businessIds.length === 1) {
    const d = sendsMod.sentByDay(db, scope.businessIds[0], dateKey, dateKey)[dateKey] || { whatsapp: 0, email: 0, failed: 0 };
    summary = { date: dateKey, whatsapp: d.whatsapp, email: d.email, failed: d.failed, total: d.whatsapp + d.email };
  }
  return { data, summary, page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalCount } };
}

// GET /dashboard/message-log/:id — the full reconstructed content for one sent
// message. `id` is "<source>:<real id>" (see MESSAGE_SOURCES above). Reconstruction
// is exact (not an approximation) for every source except the ordinary nudge's
// WhatsApp branch and SARA's scheme digest, both of which re-derive from
// CURRENTLY-live Goal/focus-plan state (documented on those functions themselves) —
// everywhere else, the log row already stores every input the original builder
// function needed, so this plays those exact same inputs back through it.
function getMessageLogDetail(db, actor, id) {
  const sepIdx = id.indexOf(':');
  const source = sepIdx === -1 ? 'nudge' : id.slice(0, sepIdx);
  const realId = sepIdx === -1 ? id : id.slice(sepIdx + 1);

  if (source === 'nudge') return getNudgeDetail(db, actor, realId);
  if (source === 'scheme_digest') return getSchemeDigestDetail(db, actor, realId);
  if (source === 'rural_commission') return getRuralCommissionDetail(db, actor, realId);
  if (source === 'inactivity_checkin') return getInactivityCheckinDetail(db, actor, realId);
  if (source === 'inactivity_escalation') return getInactivityEscalationDetail(db, actor, realId);
  if (source === 'login_day_call') return getLoginDayCallDetail(db, actor, realId);
  if (source === 'workspace_invite') return getWorkspaceInviteDetail(db, actor, realId);
  return null;
}

function getLoginDayCallDetail(db, actor, id) {
  const c = db.prepare('SELECT c.*, cp.circle AS circle FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id JOIN campaign cp ON cp.id = d.campaign_id WHERE c.id = ?').get(id);
  if (!c) return null;
  checkScope(actor, c.business_id);
  return {
    id: `login_day_call:${c.id}`,
    source: 'login_day_call',
    source_label: MESSAGE_SOURCES.login_day_call.label,
    channel: 'call',
    status: c.status === 'queued' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(c.handed_at || c.claimed_at || c.planned_at),
    error: c.status === 'failed' ? c.detail : null,
    recipient: { micro_entrepreneur_id: c.micro_entrepreneur_id, name: c.name, external_ref: c.csp_code, email: null, phone: c.mobile },
    progress_since_sent: [],
    content: { text: `The voice AI phones ${c.name} (CSP ${c.csp_code}, ${c.branch_name || 'branch not on file'}, ${c.circle} circle) about the login day for ${c.scheme_name}. Handed to the voice platform as batch ${c.batch_id || 'n/a'}; what happened on the call itself is shown on the Login Day screen.` },
  };
}

function getWorkspaceInviteDetail(db, actor, id) {
  const m = db.prepare('SELECT m.*, s.business_id AS business_id FROM workspace_invite_email m JOIN workspace_session s ON s.id = m.session_id WHERE m.id = ?').get(id);
  if (!m) return null;
  checkScope(actor, m.business_id);
  return {
    id: `workspace_invite:${m.id}`,
    source: 'workspace_invite',
    source_label: MESSAGE_SOURCES.workspace_invite.label,
    channel: 'email',
    status: m.status === 'sent' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(m.finished_at || m.created_at),
    error: m.status === 'failed' ? m.detail : null,
    recipient: { micro_entrepreneur_id: null, name: m.name, external_ref: null, email: m.to_email, phone: null },
    progress_since_sent: [],
    content: { subject: m.subject, text: m.message },
  };
}

// Real "who grew how much" detail behind Agent Effectiveness's binary
// acted/not-acted signal — per explicit user request 2026-09-28 ("ye v
// dikhna chahiye kisse kitna badha", i.e. this should also show who grew by
// how much). Deliberately mirrors agentEffectivenessRow's own EXISTS
// subquery exactly (same window, same "any progress_event counts" filter —
// including not excluding a superseded/deleted one), so this listing is
// always consistent with whichever agent's row a person clicked in from,
// never a stricter or looser number that would silently disagree with it.
// Real progress can be in different units per Goal (inr/count/percent/...),
// so this returns the real per-event rows rather than one summed total —
// summing across units would be meaningless.
function progressSince(db, { meId, goalId, sentAtMs }) {
  if (!meId || !sentAtMs) return [];
  const to = sentAtMs + OUTCOME_WINDOW_MS;
  const clauses = ['pe.micro_entrepreneur_id = ?', 'pe.recorded_at > ?', 'pe.recorded_at <= ?'];
  const params = [meId, sentAtMs, to];
  if (goalId) {
    clauses.push('pe.goal_id = ?');
    params.push(goalId);
  }
  return db
    .prepare(
      `SELECT pe.goal_id, g.title AS goal_title, pe.occurred_on, pe.value, pe.value_kind, pe.unit
       FROM progress_event pe
       LEFT JOIN goal g ON g.id = pe.goal_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY pe.recorded_at ASC`
    )
    .all(...params);
}

function checkScope(actor, businessId) {
  const scope = requireScope(actor, { business_id: businessId });
  if (!scope.all && !scope.businessIds.includes(businessId)) {
    throw new AuthorizationError('forbidden', 'This message is outside your business scope');
  }
}

function getNudgeDetail(db, actor, id) {
  const nudge = db.prepare('SELECT * FROM nudge WHERE id = ?').get(id);
  if (!nudge) return null;
  checkScope(actor, nudge.business_id);

  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(nudge.goal_id);
  const product = goal ? db.prepare('SELECT * FROM product_activity WHERE id = ?').get(goal.product_activity_id) : null;
  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(nudge.micro_entrepreneur_id);

  const base = {
    id: `nudge:${nudge.id}`,
    source: 'nudge',
    source_label: MESSAGE_SOURCES.nudge.label,
    channel: nudge.channel,
    status: nudge.status === 'send_failed' ? 'send_failed' : 'sent',
    sent_at: isoFromEpoch(nudge.sent_at || nudge.updated_at),
    error: nudge.send_error,
    recipient: me ? { micro_entrepreneur_id: me.id, name: me.full_name, external_ref: me.external_ref, email: me.email, phone: me.phone_e164 } : null,
    progress_since_sent: me ? progressSince(db, { meId: me.id, goalId: nudge.goal_id, sentAtMs: nudge.sent_at }) : [],
  };
  // An email that went out through the sender stored the EXACT subject and text at that moment — show that, not a rebuild from today's figures.
  let exportMeta = null;
  try { exportMeta = nudge.export_meta ? JSON.parse(nudge.export_meta) : null; } catch { exportMeta = null; }
  if (nudge.channel === 'email' && exportMeta && typeof exportMeta.message === 'string') {
    return { ...base, content: { subject: exportMeta.subject || null, text: exportMeta.message, exact: true } };
  }
  // A WhatsApp message handed to the sender goes out as its saved text (the same text the daily export re-lists).
  if (nudge.channel === 'whatsapp' && nudge.status === 'included_in_export' && nudge.what) {
    return { ...base, content: { text: nudge.cta ? `${nudge.what}\n\n${nudge.cta}` : nudge.what, shape: nudge.export_shape || null, exact: true } };
  }
  if (!goal || !me) return { ...base, content: null, content_error: 'Goal or partner record no longer exists' };

  try {
    if (nudge.channel === 'email') {
      const email = buildEmailContent({ me, goal, product, nudge, focusPlan });
      return { ...base, content: { subject: email.subject, html: email.html, text: email.text, shape: email.shape } };
    }
    if (nudge.channel === 'whatsapp') {
      const wa = buildWhatsAppContent(db, nudge.business_id, { me, goal, product, nudge, focusPlan });
      // Preview of the same message as a WhatsApp voice note (per explicit
      // user request 2026-09-11) — the actual audio send isn't wired up yet
      // (pending goinfinito's media API details, see voiceNote.js), but the
      // spoken script itself is real today, so an operator can already see
      // exactly what it would say.
      const voiceNote = buildVoiceNoteScript({ me, goal, product, nudge, focusPlan });
      return {
        ...base,
        content: { template_info: wa.templateInfo, shape: wa.shape, template_name: wa.templateName, voice_note_script: voiceNote.script },
      };
    }
  } catch (err) {
    return { ...base, content: null, content_error: err.message };
  }
  return { ...base, content: { text: nudge.what } };
}

// SARA's scheme digest re-derives its content from the CSP's CURRENTLY-live
// csp_focus_plan.considered, filtered down to the row's own real `focus_product` —
// the exact scheme it was about, even if the CSP's focus has since moved on to a
// different one. A real, honest best-effort (same staleness caveat already
// documented on agent/planner.js's own preview override): if that scheme's data is
// no longer in the live focus plan (e.g. the Goal was deleted), this reports why.
function getSchemeDigestDetail(db, actor, id) {
  const row = db.prepare('SELECT * FROM csp_focus_digest_action WHERE id = ?').get(id);
  if (!row) return null;
  checkScope(actor, row.business_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);

  const base = {
    id: `scheme_digest:${row.id}`,
    source: 'scheme_digest',
    source_label: MESSAGE_SOURCES.scheme_digest.label,
    channel: 'whatsapp',
    status: row.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(row.created_at),
    error: row.action === 'send_failed' ? row.detail : null,
    recipient: me ? { micro_entrepreneur_id: me.id, name: me.full_name, external_ref: me.external_ref, email: me.email, phone: me.phone_e164 } : null,
    progress_since_sent: me ? progressSince(db, { meId: me.id, sentAtMs: row.created_at }) : [],
  };
  if (!me) return { ...base, content: null, content_error: 'Partner record no longer exists' };

  try {
    const focusPlan = db
      .prepare('SELECT considered FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
      .get(row.micro_entrepreneur_id);
    const considered = focusPlan ? JSON.parse(focusPlan.considered || '[]') : [];
    const dfsEntries = considered.filter((c) => focusDigestRunner.SCHEME_DISPLAY_ORDER.includes(c.product));
    const focusEntry = considered.find((c) => c.product === row.focus_product);
    if (!dfsEntries.length || !focusEntry) {
      return { ...base, content: null, content_error: "This CSP's live scheme data no longer covers what was sent" };
    }
    const variant = VARIANTS_BY_KEY[row.variant_key] || { key: row.variant_key, encouragement: '' };
    const text = focusDigestRunner.buildSchemeSummary(dfsEntries, focusEntry, variant);
    return { ...base, content: { text, variant: variant.key } };
  } catch (err) {
    return { ...base, content: null, content_error: err.message };
  }
}

// Eric's commission email and E.Y.E.S's check-in email both store every real input
// their builder function needs right on the row — an exact replay, not an
// approximation.
function getRuralCommissionDetail(db, actor, id) {
  const row = db.prepare('SELECT * FROM csp_rural_commission_action WHERE id = ?').get(id);
  if (!row) return null;
  checkScope(actor, row.business_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);

  const base = {
    id: `rural_commission:${row.id}`,
    source: 'rural_commission',
    source_label: MESSAGE_SOURCES.rural_commission.label,
    channel: 'email',
    status: row.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(row.created_at),
    error: row.action === 'send_failed' ? row.detail : null,
    recipient: me ? { micro_entrepreneur_id: me.id, name: me.full_name, external_ref: me.external_ref, email: me.email, phone: me.phone_e164 } : null,
    progress_since_sent: me ? progressSince(db, { meId: me.id, sentAtMs: row.created_at }) : [],
  };
  if (!me) return { ...base, content: null, content_error: 'Partner record no longer exists' };

  const email = ruralCommission.buildCommissionEmail(me, {
    loginDays: row.login_days,
    loginTarget: row.login_target,
    txnCount: row.txn_count,
    txnTarget: row.txn_target,
    eligible: !!row.eligible,
    phase: row.phase,
  });
  return { ...base, content: { subject: email.subject, html: email.html, text: email.text } };
}

function getInactivityCheckinDetail(db, actor, id) {
  const row = db.prepare('SELECT * FROM csp_inactivity_action WHERE id = ?').get(id);
  if (!row) return null;
  checkScope(actor, row.business_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);

  const base = {
    id: `inactivity_checkin:${row.id}`,
    source: 'inactivity_checkin',
    source_label: MESSAGE_SOURCES.inactivity_checkin.label,
    channel: 'email',
    status: row.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(row.created_at),
    error: row.action === 'send_failed' ? row.detail : null,
    recipient: me ? { micro_entrepreneur_id: me.id, name: me.full_name, external_ref: me.external_ref, email: me.email, phone: me.phone_e164 } : null,
    progress_since_sent: me ? progressSince(db, { meId: me.id, sentAtMs: row.created_at }) : [],
  };
  if (!me) return { ...base, content: null, content_error: 'Partner record no longer exists' };

  const email = inactivityControl.buildInactivityEmail(me, row.days_inactive, row.checkpoint_days);
  return { ...base, content: { subject: email.subject, html: email.html, text: email.text } };
}

// Escalation is the one source that can't be exactly replayed: buildEscalationEmail
// needs the real "days inactive at the moment of escalation", which this table
// never stored (only the checkpoint tier, 30/60/90). Reporting an approximate
// number as if it were exact would be worse than the honest gap — so this shows the
// real stored fields instead of a fabricated message body.
function getInactivityEscalationDetail(db, actor, id) {
  const row = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE id = ?').get(id);
  if (!row) return null;
  checkScope(actor, row.business_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);

  return {
    id: `inactivity_escalation:${row.id}`,
    source: 'inactivity_escalation',
    source_label: MESSAGE_SOURCES.inactivity_escalation.label,
    channel: 'email',
    status: row.action === 'messaged' ? 'sent' : 'send_failed',
    sent_at: isoFromEpoch(row.created_at),
    error: row.action === 'send_failed' ? row.detail : null,
    recipient: { micro_entrepreneur_id: null, name: row.contact_name, external_ref: null, email: row.contact_email, phone: null },
    about: me ? { micro_entrepreneur_id: me.id, name: me.full_name, external_ref: me.external_ref } : null,
    progress_since_sent: me ? progressSince(db, { meId: me.id, sentAtMs: row.created_at }) : [],
    content: null,
    content_error: `Escalated to the ${row.escalated_to === 'dc' ? 'District Coordinator' : 'Relationship Manager'} at the ${row.checkpoint_days}-day checkpoint. The exact message text isn't stored, and can't be exactly rebuilt (the real "days inactive at send time" isn't kept on this row) — showing what's really known instead of a guess.`,
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/sara-digest-summary, GET /dashboard/sara-digest-log — real KPI
// counts + per-CSP log for SARA's daily WhatsApp focus digest
// (jobs/focusDigest/runner.js), sourced entirely from `csp_focus_digest_action`
// (migrations/0029-0031). Deliberately does NOT show "Delivered"/"Seen-Read"/
// "Response" columns some other dashboards have — this app has no inbound
// WhatsApp DLR (delivery-receipt) webhook wired up anywhere (only an unused
// `dlrUrl` config field), so there is no real data for those; `action`
// ('messaged' = goinfinito accepted it / 'send_failed' / the two skip reasons)
// is the honest ceiling of what's actually known here.
// ---------------------------------------------------------------------------------
function getSaraDigestSummary(db, actor, query) {
  const scope = requireScope(actor, query);
  const date = query.date || today();
  const biz = bizClause('a', scope);

  const rows = db
    .prepare(`SELECT action, COUNT(*) AS n FROM csp_focus_digest_action a WHERE ${biz.sql} AND a.day_key = ? GROUP BY action`)
    .all(...biz.params, date);

  const counts = { messaged: 0, skipped_no_consent: 0, skipped_no_contact: 0, send_failed: 0 };
  for (const r of rows) if (r.action in counts) counts[r.action] = r.n;
  const dispatched = counts.messaged + counts.skipped_no_consent + counts.skipped_no_contact + counts.send_failed;

  return {
    date,
    dispatched,
    messaged: counts.messaged,
    skipped: counts.skipped_no_consent + counts.skipped_no_contact,
    failed: counts.send_failed,
  };
}

function getSaraDigestLog(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));
  const offset = decodeOffset(query.cursor);
  const date = query.date || today();

  const biz = bizClause('a', scope);
  const clauses = [biz.sql, 'a.day_key = ?'];
  const params = [...biz.params, date];
  if (query.status) {
    clauses.push('a.action = ?');
    params.push(query.status);
  }
  if (query.q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    params.push(`%${query.q}%`, `%${query.q}%`);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM csp_focus_digest_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id ${where}`)
    .get(...params);

  const rows = db
    .prepare(
      `SELECT a.id, a.day_key, a.focus_product, a.action, a.detail, a.variant_key, a.progress_value_at_send, a.created_at,
              a.micro_entrepreneur_id, me.full_name AS me_name, me.external_ref AS me_external_ref, me.phone_e164 AS me_phone
       FROM csp_focus_digest_action a
       LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const data = page.map((r) => ({
    id: r.id,
    day_key: r.day_key,
    focus_product: r.focus_product,
    action: r.action,
    detail: r.detail,
    variant_key: r.variant_key,
    progress_value_at_send: r.progress_value_at_send,
    recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref, phone: r.me_phone },
    dispatched_at: isoFromEpoch(r.created_at),
  }));

  return { data: attachSaraGoals(db, data), page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n } };
}

// Best-effort "what is the real goal behind this message" for a SARA digest row.
// csp_focus_digest_action doesn't store a target_value itself (see migration
// 0030/0031's header) — but the CURRENT csp_focus_plan.considered JSON for that
// CSP (written by focusPlanner.js#planFocus, one row per sibling goal it weighed)
// does, keyed by product. This is a LIVE read (today's plan, not the plan that was
// actually in effect the day the row was sent) — same accepted approximation this
// app already uses for getSchemeDigestDetail's reconstructed message body.
function attachSaraGoals(db, rows) {
  const meIds = Array.from(new Set(rows.map((r) => r.recipient.micro_entrepreneur_id))).filter(Boolean);
  if (!meIds.length) return rows;
  const plans = db
    .prepare(
      `SELECT micro_entrepreneur_id, considered FROM csp_focus_plan
       WHERE micro_entrepreneur_id IN (${meIds.map(() => '?').join(',')}) AND superseded_by IS NULL`
    )
    .all(...meIds);
  const consideredByMe = new Map();
  for (const p of plans) {
    try {
      consideredByMe.set(p.micro_entrepreneur_id, JSON.parse(p.considered || '[]'));
    } catch {
      consideredByMe.set(p.micro_entrepreneur_id, []);
    }
  }
  return rows.map((r) => {
    const considered = consideredByMe.get(r.recipient.micro_entrepreneur_id) || [];
    const entry = considered.find((c) => c.product === r.focus_product);
    return {
      ...r,
      goal: entry ? { target_value: entry.target_value, progress_value: entry.progress_value } : null,
    };
  });
}

// ---------------------------------------------------------------------------------
// GET /dashboard/eric-commission-summary, GET /dashboard/eric-commission-log —
// "Eric" (Rural Commission Assurance, migrations/0028): real month-start /
// month-end nudges about the ₹2,000 rural commission, straight off
// csp_rural_commission_action. Unlike SARA's table, this one already stores the
// real goal directly on every row (login_target/txn_target) — no join needed.
// ---------------------------------------------------------------------------------

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

// csp_rural_commission_action is an append-only AUDIT log — one frozen
// snapshot per (CSP, month, phase), exactly as it looked the moment Eric
// actually decided to act. It deliberately never gets rewritten, same as
// every other audit table in this app. But that means a real Sheet Sync fix
// (2026-09-04: the "Total Transactions" target column was reading the wrong
// field, e.g. a ₹42,328 commission figure passed off as a transaction-count
// target) leaves every row already logged this month permanently showing
// the stale, wrong numbers — a human looking at "what's CSP X's situation
// right now" doesn't want that history, they want the truth as of now. So
// both endpoints below join the LIVE goal, the same way getSaraDigestLog
// already does for SARA's considered-JSON reconstruction: `action`/`detail`/
// `dispatched_at` stay the real historical record of what was sent (or
// failed to send) and why; `login_days/login_target/txn_count/txn_target/
// eligible` are recomputed fresh from the real Goal rows every request.
function attachLiveEricGoals(db, rows) {
  const meIds = Array.from(new Set(rows.map((r) => r.micro_entrepreneur_id))).filter(Boolean);
  if (!meIds.length) return new Map();
  const goalRows = db
    .prepare(
      `SELECT g.micro_entrepreneur_id, pa.external_ref AS product, g.target_value, g.progress_value
       FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE g.micro_entrepreneur_id IN (${meIds.map(() => '?').join(',')})
         AND pa.external_ref IN ('login-days', 'total-transactions')
         AND g.status = 'active' AND g.deleted_at IS NULL`
    )
    .all(...meIds);
  const byMe = new Map();
  for (const g of goalRows) {
    const entry = byMe.get(g.micro_entrepreneur_id) || {};
    if (g.product === 'login-days') {
      entry.loginDays = g.progress_value;
      entry.loginTarget = g.target_value;
    } else {
      entry.txnCount = g.progress_value;
      entry.txnTarget = g.target_value;
    }
    byMe.set(g.micro_entrepreneur_id, entry);
  }
  return byMe;
}

function getEricCommissionSummary(db, actor, query) {
  const scope = requireScope(actor, query);
  const monthKey = query.month || currentMonthKey();
  const biz = bizClause('a', scope);

  const rows = db
    .prepare(`SELECT action, COUNT(*) AS n FROM csp_rural_commission_action a WHERE ${biz.sql} AND a.month_key = ? GROUP BY action`)
    .all(...biz.params, monthKey);

  const counts = { messaged: 0, skipped_no_consent: 0, skipped_no_contact: 0, send_failed: 0 };
  for (const r of rows) if (r.action in counts) counts[r.action] = r.n;
  const dispatched = counts.messaged + counts.skipped_no_consent + counts.skipped_no_contact + counts.send_failed;

  // Live, not the frozen `eligible` flag stored at send time — see
  // attachLiveEricGoals's header comment for why.
  const meRows = db
    .prepare(`SELECT DISTINCT a.micro_entrepreneur_id FROM csp_rural_commission_action a WHERE ${biz.sql} AND a.month_key = ?`)
    .all(...biz.params, monthKey);
  const liveByMe = attachLiveEricGoals(db, meRows.map((r) => ({ micro_entrepreneur_id: r.micro_entrepreneur_id })));
  let eligible = 0;
  for (const g of liveByMe.values()) {
    if (g.loginDays != null && g.loginTarget != null && g.txnCount != null && g.txnTarget != null && g.loginDays >= g.loginTarget && g.txnCount >= g.txnTarget) {
      eligible++;
    }
  }

  return {
    month: monthKey,
    dispatched,
    messaged: counts.messaged,
    skipped: counts.skipped_no_consent + counts.skipped_no_contact,
    failed: counts.send_failed,
    eligible,
  };
}

function getEricCommissionLog(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));
  const offset = decodeOffset(query.cursor);
  const monthKey = query.month || currentMonthKey();

  const biz = bizClause('a', scope);
  const clauses = [biz.sql, 'a.month_key = ?'];
  const params = [...biz.params, monthKey];
  if (query.status) {
    clauses.push('a.action = ?');
    params.push(query.status);
  }
  if (query.phase) {
    clauses.push('a.phase = ?');
    params.push(query.phase);
  }
  if (query.q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    params.push(`%${query.q}%`, `%${query.q}%`);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM csp_rural_commission_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id ${where}`)
    .get(...params);

  const rows = db
    .prepare(
      `SELECT a.id, a.month_key, a.phase, a.login_days, a.login_target, a.txn_count, a.txn_target, a.eligible,
              a.action, a.detail, a.created_at,
              a.micro_entrepreneur_id, me.full_name AS me_name, me.external_ref AS me_external_ref, me.phone_e164 AS me_phone
       FROM csp_rural_commission_action a
       LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const liveByMe = attachLiveEricGoals(db, page);

  const data = page.map((r) => {
    const live = liveByMe.get(r.micro_entrepreneur_id);
    const loginDays = live && live.loginDays != null ? live.loginDays : r.login_days;
    const loginTarget = live && live.loginTarget != null ? live.loginTarget : r.login_target;
    const txnCount = live && live.txnCount != null ? live.txnCount : r.txn_count;
    const txnTarget = live && live.txnTarget != null ? live.txnTarget : r.txn_target;
    return {
      id: r.id,
      month_key: r.month_key,
      phase: r.phase,
      login_days: loginDays,
      login_target: loginTarget,
      txn_count: txnCount,
      txn_target: txnTarget,
      eligible: loginDays >= loginTarget && txnCount >= txnTarget,
      action: r.action,
      detail: r.detail,
      recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref, phone: r.me_phone },
      dispatched_at: isoFromEpoch(r.created_at),
    };
  });

  return { data, page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n } };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/eyes-inactivity-summary, GET /dashboard/eyes-inactivity-log —
// "E.Y.E.S" (Inactivity Control, migrations/0027 + 0035): real daily checkpoint
// messages at 3/7/15/30/60/90 days inactive, off csp_inactivity_action —
// straight off today's actual send log, same shape as SARA's and Eric's own
// dashboards. checkpoint_days/days_inactive are the real "goal" here (the
// checkpoint that fired vs. how inactive the CSP actually was at that moment).
// ---------------------------------------------------------------------------------

// Epoch-ms [start, end) bounds for one UTC calendar day — csp_inactivity_action
// has no day_key column (unlike csp_focus_digest_action), only a real epoch
// created_at, so a "for this date" filter needs real bounds, not a string match.
function dayBoundsMs(dateIso) {
  const start = Date.parse(`${dateIso}T00:00:00.000Z`);
  return { start, end: start + 24 * 60 * 60 * 1000 };
}

function getEyesInactivitySummary(db, actor, query) {
  const scope = requireScope(actor, query);
  const date = query.date || today();
  const { start, end } = dayBoundsMs(date);
  const biz = bizClause('a', scope);

  const rows = db
    .prepare(`SELECT action, COUNT(*) AS n FROM csp_inactivity_action a WHERE ${biz.sql} AND a.created_at >= ? AND a.created_at < ? GROUP BY action`)
    .all(...biz.params, start, end);

  const counts = { messaged: 0, skipped_no_consent: 0, skipped_no_contact: 0, send_failed: 0 };
  for (const r of rows) if (r.action in counts) counts[r.action] = r.n;
  const dispatched = counts.messaged + counts.skipped_no_consent + counts.skipped_no_contact + counts.send_failed;

  const escalatedRow = db
    .prepare(`SELECT COUNT(*) AS n FROM csp_inactivity_action a WHERE ${biz.sql} AND a.created_at >= ? AND a.created_at < ? AND a.escalated = 1`)
    .get(...biz.params, start, end);

  return {
    date,
    dispatched,
    messaged: counts.messaged,
    skipped: counts.skipped_no_consent + counts.skipped_no_contact,
    failed: counts.send_failed,
    escalated: escalatedRow.n,
  };
}

function getEyesInactivityLog(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));
  const offset = decodeOffset(query.cursor);
  const date = query.date || today();
  const { start, end } = dayBoundsMs(date);

  const biz = bizClause('a', scope);
  const clauses = [biz.sql, 'a.created_at >= ?', 'a.created_at < ?'];
  const params = [...biz.params, start, end];
  if (query.status) {
    clauses.push('a.action = ?');
    params.push(query.status);
  }
  if (query.checkpoint) {
    clauses.push('a.checkpoint_days = ?');
    params.push(Number(query.checkpoint));
  }
  if (query.q) {
    clauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    params.push(`%${query.q}%`, `%${query.q}%`);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM csp_inactivity_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id ${where}`)
    .get(...params);

  const rows = db
    .prepare(
      `SELECT a.id, a.checkpoint_days, a.days_inactive, a.escalated, a.action, a.detail, a.created_at,
              a.micro_entrepreneur_id, me.full_name AS me_name, me.external_ref AS me_external_ref, me.phone_e164 AS me_phone
       FROM csp_inactivity_action a
       LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const data = page.map((r) => ({
    id: r.id,
    checkpoint_days: r.checkpoint_days,
    days_inactive: r.days_inactive,
    escalated: !!r.escalated,
    action: r.action,
    detail: r.detail,
    recipient: { micro_entrepreneur_id: r.micro_entrepreneur_id, name: r.me_name, external_ref: r.me_external_ref, phone: r.me_phone },
    dispatched_at: isoFromEpoch(r.created_at),
  }));

  return { data, page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n } };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/insights-overview — "which CSP has been given which insight,
// by name" across the WHOLE business, newest first — the flat summary list
// GET /dashboard/csp-journey can't give you since it only ever shows one CSP
// at a time. Every row is a real agent_insight_knowledge entry (or, for a
// review that failed outright, a real agent_insight_run failure) joined
// straight to the real partner/product names — nothing synthesized.
// ---------------------------------------------------------------------------------
function getInsightsOverview(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 40));
  const offset = decodeOffset(query.cursor);

  const kBiz = bizClause('k', scope);
  const kClauses = [kBiz.sql];
  const kParams = [...kBiz.params];
  if (query.q) {
    kClauses.push('(me.full_name LIKE ? OR me.external_ref LIKE ?)');
    kParams.push(`%${query.q}%`, `%${query.q}%`);
  }

  const knowledgeRows = db
    .prepare(
      `SELECT k.id, k.micro_entrepreneur_id, k.created_at, k.severity, k.assessment,
              k.recommendation_instruction, k.recommendation_directive_type,
              me.full_name AS me_name, me.external_ref AS me_external_ref, pa.name AS product_name
       FROM agent_insight_knowledge k
       JOIN micro_entrepreneur me ON me.id = k.micro_entrepreneur_id
       JOIN product_activity pa ON pa.id = k.product_activity_id
       WHERE ${kClauses.join(' AND ')}
       ORDER BY k.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...kParams, limit + 1, offset);

  const hasMore = knowledgeRows.length > limit;
  const page = hasMore ? knowledgeRows.slice(0, limit) : knowledgeRows;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_insight_knowledge k JOIN micro_entrepreneur me ON me.id = k.micro_entrepreneur_id WHERE ${kClauses.join(' AND ')}`)
    .get(...kParams);

  const data = page.map((r) => ({
    id: r.id,
    micro_entrepreneur_id: r.micro_entrepreneur_id,
    micro_entrepreneur_name: r.me_name,
    external_ref: r.me_external_ref,
    product_name: r.product_name,
    severity: r.severity,
    assessment: r.assessment,
    recommendation: r.recommendation_instruction
      ? { directive_type: r.recommendation_directive_type, instruction: r.recommendation_instruction }
      : null,
    created_at: isoFromEpoch(r.created_at),
  }));

  return { data, page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n } };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/insight-run/:id — "what exactly did the AI look at and decide,
// in plain language" for one Insights Agent review. Every field here is real:
// the per-product evaluations it recorded (agent_insight_knowledge), and for
// each one that came with a suggestion, whether that suggestion actually got
// applied to a real plan (looked up in agent_feedback by matching instruction
// text) and whether it's still in effect. The frontend does the plain-English
// phrasing; this just returns the underlying facts, structured.
// ---------------------------------------------------------------------------------
function getInsightRunDetail(db, actor, runId) {
  const run = db.prepare('SELECT * FROM agent_insight_run WHERE id = ?').get(runId);
  if (!run) return null;
  const scope = requireScope(actor, { business_id: run.business_id });
  if (!scope.all && !scope.businessIds.includes(run.business_id)) {
    throw new AuthorizationError('forbidden', 'This review is outside your business scope');
  }

  const me = db.prepare('SELECT full_name, external_ref FROM micro_entrepreneur WHERE id = ?').get(run.micro_entrepreneur_id);

  const knowledgeRows = db
    .prepare(
      `SELECT k.*, pa.name AS product_name, pa.id AS product_activity_id
       FROM agent_insight_knowledge k
       JOIN product_activity pa ON pa.id = k.product_activity_id
       WHERE k.insight_run_id = ?
       ORDER BY k.created_at ASC`
    )
    .all(runId);

  const evaluations = knowledgeRows.map((k) => {
    let applied = false;
    let feedbackStatus = null;
    let effectiveUntil = null;
    if (k.recommendation_instruction) {
      const goal = db
        .prepare('SELECT id FROM goal WHERE micro_entrepreneur_id = ? AND product_activity_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(run.micro_entrepreneur_id, k.product_activity_id);
      if (goal) {
        const fb = db
          .prepare(
            `SELECT status, effective_until FROM agent_feedback
             WHERE goal_id = ? AND created_by = 'system:insights-agent' AND instruction LIKE ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(goal.id, `${k.recommendation_instruction}%`);
        if (fb) {
          applied = true;
          feedbackStatus = fb.status;
          effectiveUntil = fb.effective_until;
        }
      }
    }
    return {
      product_name: k.product_name,
      severity: k.severity,
      assessment: k.assessment,
      recommendation: k.recommendation_instruction
        ? { directive_type: k.recommendation_directive_type, instruction: k.recommendation_instruction }
        : null,
      applied,
      feedback_status: feedbackStatus,
      effective_until: effectiveUntil,
    };
  });

  return {
    run: { id: run.id, status: run.status, run_at: isoFromEpoch(run.run_at), error: run.error },
    recipient: me ? { name: me.full_name, external_ref: me.external_ref } : null,
    evaluations,
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/csp-journey?micro_entrepreneur_id=... — "walk me through what
// actually happened for THIS ONE CSP, step by step, like a person carrying a
// file from desk to desk." Every step below is a real row this app's own agents
// wrote — the Per-Goal Planner's own rationale, the CSP Focus Agent's own
// considered-list + reasoning, who acknowledged it (a human, or the Auto-Ack
// agent standing in for one) and why that was judged safe, the Nudge Sender's
// real outcome, and the Insights Agent's own recorded evaluation — assembled
// into one chronological narrative for this CSP only. Nothing here is
// synthesized text; every `detail` string quotes the actual stored rationale.
// ---------------------------------------------------------------------------------
function getCspJourney(db, actor, query) {
  const scope = requireScope(actor, query);
  const meId = query.micro_entrepreneur_id;
  if (!meId) {
    const err = new Error('micro_entrepreneur_id is required');
    err.statusCode = 400;
    err.code = 'missing_micro_entrepreneur_id';
    throw err;
  }

  const meBiz = bizClause('me', scope);
  const me = db.prepare(`SELECT me.* FROM micro_entrepreneur me WHERE me.id = ? AND ${meBiz.sql}`).get(meId, ...meBiz.params);
  if (!me) return null;

  const goals = db
    .prepare(
      `SELECT g.*, pa.name AS product_name, pa.external_ref AS product_ref
       FROM goal g LEFT JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE g.micro_entrepreneur_id = ? AND g.deleted_at IS NULL
       ORDER BY g.created_at ASC`
    )
    .all(meId);

  const steps = [];

  for (const goal of goals) {
    const plans = db
      .prepare(`SELECT * FROM agent_plan WHERE goal_id = ? ORDER BY version ASC`)
      .all(goal.id);
    for (const plan of plans) {
      const productLabel = goal.product_name || goal.title;
      steps.push({
        ts: plan.last_planned_at,
        actor: 'Per-Goal Planner',
        title: `Planned ${productLabel} (v${plan.version}) → ${plan.status}`,
        detail: plan.rationale,
        goal_id: goal.id,
        meta: { channel: plan.recommended_channel, superseded: !!plan.superseded_by },
      });
      if (plan.acknowledged_at) {
        const byAuto = plan.acknowledged_by === 'system:auto-ack-agent';
        steps.push({
          ts: plan.acknowledged_at,
          actor: byAuto ? 'Auto-Ack Agent' : 'Human reviewer',
          title: `Acknowledged ${productLabel}'s plan (v${plan.acknowledged_version || plan.version})`,
          detail: byAuto
            ? 'Auto-acknowledged: grounded in real partner data, not a generic fallback, not a call, and not compliance-flavored — cleared the safe-to-auto-ack bar.'
            : `Acknowledged by ${plan.acknowledged_by}.`,
          goal_id: goal.id,
          meta: {},
        });
      }
      const nudges = db.prepare(`SELECT * FROM nudge WHERE agent_plan_id = ? ORDER BY created_at ASC`).all(plan.id);
      for (const n of nudges) {
        if (n.status === 'sent' || n.status === 'send_failed') {
          steps.push({
            ts: n.updated_at,
            actor: 'Nudge Sender',
            title:
              n.status === 'sent'
                ? `Sent ${n.channel} for ${productLabel}`
                : `Failed to send ${n.channel} for ${productLabel}`,
            detail: n.status === 'sent' ? `"${n.what}" — ${n.cta}` : n.send_error || 'send failed',
            goal_id: goal.id,
            meta: { channel: n.channel, ok: n.status === 'sent' },
          });
        } else if (n.status === 'withheld') {
          steps.push({
            ts: n.updated_at,
            actor: 'CSP Focus Agent',
            title: `Withheld ${productLabel}'s nudge`,
            detail: n.withheld_reason === 'not_focus_this_period' ? 'Not this period\'s chosen focus product.' : n.withheld_reason || 'withheld',
            goal_id: goal.id,
            meta: {},
          });
        }
      }
    }

    const knowledge = db
      .prepare(
        `SELECT k.*, r.status AS run_status FROM agent_insight_knowledge k
         LEFT JOIN agent_insight_run r ON r.id = k.insight_run_id
         WHERE k.micro_entrepreneur_id = ? AND k.product_activity_id = ?
         ORDER BY k.created_at ASC`
      )
      .all(meId, goal.product_activity_id);
    for (const k of knowledge) {
      steps.push({
        ts: k.created_at,
        actor: 'Insights Agent',
        title: `Reviewed ${goal.product_name || goal.title} — severity ${k.severity}`,
        detail: k.recommendation_instruction ? `${k.assessment} → recommended: "${k.recommendation_instruction}"` : `${k.assessment} → no change recommended.`,
        goal_id: goal.id,
        meta: { insight_run_id: k.insight_run_id, knowledge_id: k.id },
      });
    }
  }

  // The RM Planner agent: each day it put this CSP on an RM's call list, and what the RM then recorded.
  const rmCalls = db
    .prepare('SELECT * FROM rm_daily_plan WHERE business_id = ? AND external_ref = ? ORDER BY plan_date ASC')
    .all(me.business_id, me.external_ref);
  for (const c of rmCalls) {
    let reasons = [];
    try {
      reasons = JSON.parse(c.reasons);
    } catch {
      reasons = [];
    }
    steps.push({
      ts: c.generated_at,
      actor: 'RM Planner',
      title: `Put on ${c.rm_name}'s call list for ${c.plan_date} (#${c.rank}, ${c.priority})`,
      detail: `${reasons.join('; ')}. Daily target for this CSP: ${Math.round(c.daily_target_txns)} transactions.`,
      goal_id: null,
      meta: { plan_date: c.plan_date },
    });
    if (c.outcome_at) {
      steps.push({
        ts: c.outcome_at,
        actor: 'RM',
        title: `${c.rm_name} recorded: ${c.status}`,
        detail: c.note || `Call marked ${c.status}.`,
        goal_id: null,
        meta: { plan_date: c.plan_date },
      });
    }
  }

  const focusHistory = db
    .prepare(`SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? ORDER BY version ASC`)
    .all(meId);
  for (const f of focusHistory) {
    steps.push({
      ts: f.last_planned_at,
      actor: 'CSP Focus Agent',
      title: `Chose this month's focus (v${f.version}) — ${f.focus_reason}`,
      detail: f.rationale,
      goal_id: f.focus_goal_id,
      meta: { considered: (() => { try { return JSON.parse(f.considered); } catch { return []; } })() },
    });
  }

  const insightRuns = db.prepare(`SELECT * FROM agent_insight_run WHERE micro_entrepreneur_id = ? ORDER BY run_at ASC`).all(meId);
  for (const r of insightRuns) {
    if (r.status === 'failed') {
      steps.push({
        ts: r.run_at,
        actor: 'Insights Agent',
        title: 'Review failed',
        detail: r.error || 'every product evaluation failed or was unparseable',
        goal_id: null,
        meta: { insight_run_id: r.id },
      });
    }
  }

  steps.sort((a, b) => a.ts - b.ts);

  return {
    micro_entrepreneur: { id: me.id, name: me.full_name, external_ref: me.external_ref },
    goals: goals.map((g) => ({ id: g.id, title: g.title, product_name: g.product_name, pace_status: g.pace_status })),
    hierarchy: (() => {
      try {
        return buildCspHierarchy(db, me, goals);
      } catch (err) {
        return { layers: [], error: err.message };
      }
    })(),
    steps: steps.map((s) => ({ ...s, ts: isoFromEpoch(s.ts) })),
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/goals
// ---------------------------------------------------------------------------------
function listGoals(db, actor, query) {
  const scope = requireScope(actor, query);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 20));
  const offset = decodeOffset(query.cursor);

  const clauses = ["g.deleted_at IS NULL"];
  const params = [];
  if (!scope.all) {
    clauses.push(`g.business_id IN (${scope.businessIds.map(() => '?').join(',')})`);
    params.push(...scope.businessIds);
  }
  if (query.goal_type) {
    clauses.push('g.goal_type = ?');
    params.push(query.goal_type);
  }
  if (query.pace_status) {
    clauses.push('g.pace_status = ?');
    params.push(query.pace_status);
  }
  if (query.product_activity_id) {
    clauses.push('g.product_activity_id = ?');
    params.push(query.product_activity_id);
  }
  if (query.tier) {
    clauses.push('me.tier = ?');
    params.push(query.tier);
  }
  if (query.geo_state) {
    clauses.push('me.geo_state = ?');
    params.push(query.geo_state);
  }
  if (query.tag) {
    clauses.push('EXISTS (SELECT 1 FROM me_tag mt WHERE mt.micro_entrepreneur_id = g.micro_entrepreneur_id AND mt.tag = ?)');
    params.push(query.tag);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM goal g JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id ${where}`)
    .get(...params);
  const rows = db
    .prepare(
      `SELECT g.*, me.full_name AS me_full_name, me.external_ref AS me_ref, me.tier AS me_tier,
              pa.id AS pa_id, pa.name AS pa_name, pa.kind AS pa_kind
       FROM goal g
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       JOIN product_activity pa ON pa.id = g.product_activity_id
       ${where}
       ORDER BY g.pace_status ASC, g.updated_at DESC, g.id ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    data: page.map((row) => ({
      id: row.id,
      external_ref: row.external_ref,
      title: row.title,
      goal_type: row.goal_type,
      metric: row.metric,
      target_value: row.target_value,
      unit: row.unit,
      progress_value: row.progress_value,
      progress_pct: row.progress_pct,
      pace_status: row.pace_status,
      micro_entrepreneur: { id: row.micro_entrepreneur_id, full_name: row.me_full_name, external_ref: row.me_ref, tier: row.me_tier },
      product_activity: { id: row.pa_id, name: row.pa_name, kind: row.pa_kind },
    })),
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/plans — same list/shape as GET /agent-plans (api-contract §9.3)
// ---------------------------------------------------------------------------------
function listPlansForDashboard(db, actor, query) {
  const normalized = { ...query };
  if (query.plan_status) normalized.status = query.plan_status;
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 20));
  const offset = decodeOffset(query.cursor);
  const { where, params } = buildPlanWhere(db, actor, normalized);

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM agent_plan ap JOIN goal g ON g.id = ap.goal_id JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id ${where}`
    )
    .get(...params);
  const rows = db
    .prepare(`${PLAN_SELECT} ${where} ${sortClause(normalized.sort)} LIMIT ? OFFSET ?`)
    .all(...params, limit + 1, offset);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  // Status totals for the SAME filter set minus the status filter itself, so the
  // strip's counts always agree with what's actually filterable (functional-spec §7.5 AC4).
  const { where: totalsWhere, params: totalsParams } = buildPlanWhere(db, actor, { ...normalized, status: undefined });
  const statusRows = db
    .prepare(
      `SELECT ap.status AS status, COUNT(*) AS n FROM agent_plan ap JOIN goal g ON g.id = ap.goal_id JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id ${totalsWhere} GROUP BY ap.status`
    )
    .all(...totalsParams);
  const totals = { verified: 0, running: 0, parked: 0, failed: 0 };
  for (const row of statusRows) if (totals[row.status] !== undefined) totals[row.status] = row.n;

  return {
    data: page.map(rowToSummary),
    totals,
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

// ---------------------------------------------------------------------------------
// GET /dashboard/trends
// ---------------------------------------------------------------------------------
function lastNMonths(n) {
  const out = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function getTrend(db, actor, query) {
  const scope = requireScope(actor, query);
  const metric = query.metric;
  const months = lastNMonths(MONTH_LOOKBACK);
  const goalBiz = bizClause('g', scope);

  if (metric === 'earnings_mom') {
    const rows = db
      .prepare(
        `SELECT strftime('%Y-%m', pe.occurred_on) AS bucket, SUM(pe.value) AS total
         FROM progress_event pe JOIN goal g ON g.id = pe.goal_id
         WHERE g.metric = 'earnings' AND pe.deleted_at IS NULL AND pe.superseded_at IS NULL AND ${goalBiz.sql}
         GROUP BY bucket`
      )
      .all(...goalBiz.params);
    const byBucket = new Map(rows.map((r) => [r.bucket, r.total]));
    const series = [];
    let prev = null;
    for (const bucket of months) {
      const cur = byBucket.get(bucket) || 0;
      const value = prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : 0;
      series.push({ period: bucket, value, unit: 'percent' });
      prev = cur || prev;
    }
    return { metric, granularity: 'month', series };
  }

  if (metric === 'goal_achievement_rate' || metric === 'activity_completion_rate') {
    const kindFilter = metric === 'activity_completion_rate' ? "AND pa.kind = 'activity'" : '';
    const rows = db
      .prepare(
        `SELECT strftime('%Y-%m', pe.occurred_on) AS bucket, g.goal_type AS goal_type,
                COUNT(DISTINCT g.id) AS total,
                COUNT(DISTINCT CASE WHEN g.pace_status = 'achieved' THEN g.id END) AS achieved
         FROM progress_event pe
         JOIN goal g ON g.id = pe.goal_id
         JOIN product_activity pa ON pa.id = g.product_activity_id
         WHERE pe.deleted_at IS NULL AND pe.superseded_at IS NULL AND ${goalBiz.sql} ${kindFilter}
         GROUP BY bucket, g.goal_type`
      )
      .all(...goalBiz.params);
    const byBucket = new Map();
    for (const row of rows) byBucket.set(`${row.bucket}|${row.goal_type}`, row);
    const series = [];
    const goalTypes = metric === 'goal_achievement_rate' ? ['monthly_recurring', 'one_time'] : [undefined];
    for (const bucket of months) {
      for (const goalType of goalTypes) {
        const row = goalType ? byBucket.get(`${bucket}|${goalType}`) : [...byBucket.entries()].filter(([k]) => k.startsWith(`${bucket}|`)).reduce(
          (acc, [, r]) => ({ total: acc.total + r.total, achieved: acc.achieved + r.achieved }),
          { total: 0, achieved: 0 }
        );
        const total = row ? row.total : 0;
        const achieved = row ? row.achieved : 0;
        series.push({
          period: bucket,
          ...(goalType ? { goal_type: goalType } : {}),
          value: total ? Math.round((achieved / total) * 1000) / 10 : 0,
          unit: 'percent',
        });
      }
    }
    return { metric, granularity: 'month', series };
  }

  const err = new Error(`Unknown trend metric '${metric}'.`);
  err.statusCode = 400;
  err.code = 'validation_error';
  throw err;
}

// ---------------------------------------------------------------------------------
// dashboard_segment CRUD
// ---------------------------------------------------------------------------------
function rowToSegment(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    name: row.name,
    owner_id: row.owner_id,
    visibility: row.visibility,
    filter_business_ids: row.filter_business_ids ? JSON.parse(row.filter_business_ids) : null,
    filter_goal_types: row.filter_goal_types ? JSON.parse(row.filter_goal_types) : null,
    filter_channels: row.filter_channels ? JSON.parse(row.filter_channels) : null,
    filter_pace_status: row.filter_pace_status ? JSON.parse(row.filter_pace_status) : null,
    filter_plan_status: row.filter_plan_status ? JSON.parse(row.filter_plan_status) : null,
    filter_tags: row.filter_tags ? JSON.parse(row.filter_tags) : null,
    filter_date_range: row.filter_date_range ? JSON.parse(row.filter_date_range) : null,
    sort: row.sort,
  };
}

function listSegments(db, actor) {
  const rows = db
    .prepare(
      `SELECT * FROM dashboard_segment WHERE deleted_at IS NULL AND (
         visibility = 'platform'
         OR owner_id = ?
         OR (visibility = 'business' AND business_id = ?)
       ) ORDER BY created_at DESC`
    )
    .all(actor.userId, actor.businessId);
  return { data: rows.map(rowToSegment), page: { limit: rows.length, next_cursor: null, total_count: rows.length } };
}

function createSegment(db, actor, body) {
  if (!body || !body.name || !['private', 'business', 'platform'].includes(body.visibility)) {
    return { status: 422, body: errorBody('validation_error', 'name and a valid visibility are required.') };
  }
  if (body.visibility === 'platform' && actor.role !== 'operator') {
    return { status: 403, body: errorBody('forbidden', 'Only a Platform Operator can save a platform-visibility segment.') };
  }
  const businessId = body.visibility === 'platform' ? null : actor.businessId || body.filter_business_ids?.[0] || null;
  const id = require('node:crypto').randomUUID();
  const ts = Date.now();
  db.prepare(
    `INSERT INTO dashboard_segment (
      id, business_id, name, owner_id, visibility, filter_business_ids, filter_goal_types,
      filter_channels, filter_pace_status, filter_plan_status, filter_tags, filter_date_range,
      sort, created_at, created_by, updated_at, updated_by
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    businessId,
    body.name,
    actor.userId,
    body.visibility,
    body.filter_business_ids ? JSON.stringify(body.filter_business_ids) : null,
    body.filter_goal_types ? JSON.stringify(body.filter_goal_types) : null,
    body.filter_channels ? JSON.stringify(body.filter_channels) : null,
    body.filter_pace_status ? JSON.stringify(body.filter_pace_status) : null,
    body.filter_plan_status ? JSON.stringify(body.filter_plan_status) : null,
    body.filter_tags ? JSON.stringify(body.filter_tags) : null,
    body.filter_date_range ? JSON.stringify(body.filter_date_range) : null,
    body.sort || null,
    ts,
    actor.userId,
    ts,
    actor.userId
  );
  const row = db.prepare('SELECT * FROM dashboard_segment WHERE id = ?').get(id);
  return { status: 201, body: rowToSegment(row) };
}

function deleteSegment(db, actor, id) {
  const row = db.prepare('SELECT * FROM dashboard_segment WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return { status: 404, body: errorBody('not_found', 'No such saved segment.') };
  if (row.owner_id !== actor.userId && actor.role !== 'operator') {
    return { status: 403, body: errorBody('forbidden', 'Only the owner or a Platform Operator can delete this segment.') };
  }
  db.prepare('UPDATE dashboard_segment SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
    Date.now(),
    Date.now(),
    actor.userId,
    id
  );
  return { status: 204, body: null };
}

function createDashboardHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;
    const matchesDashboard = p === PREFIX_DASHBOARD || p.startsWith(`${PREFIX_DASHBOARD}/`);
    const matchesSegments = p === PREFIX_SEGMENTS || p.startsWith(`${PREFIX_SEGMENTS}/`);
    if (!matchesDashboard && !matchesSegments) return false;

    if (!req.auth) {
      sendJson(res, 401, errorBody('unauthorized', 'Sign in first.'));
      return true;
    }
    const actor = req.auth;
    const query = Object.fromEntries(url.searchParams.entries());

    try {
      if (matchesSegments) {
        const rest = p.slice(PREFIX_SEGMENTS.length).replace(/^\/+/, '');
        if (!rest) {
          if (req.method === 'GET') {
            sendJson(res, 200, listSegments(db, actor));
          } else if (req.method === 'POST') {
            const body = await readBody(req);
            const result = createSegment(db, actor, body);
            sendJson(res, result.status, result.body);
          } else {
            sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_SEGMENTS}`));
          }
          return true;
        }
        if (req.method === 'DELETE') {
          const result = deleteSegment(db, actor, decodeURIComponent(rest));
          if (result.status === 204) {
            res.writeHead(204);
            res.end();
          } else {
            sendJson(res, result.status, result.body);
          }
          return true;
        }
        sendJson(res, 404, errorBody('not_found', 'No such saved-segment route.'));
        return true;
      }

      const sub = p.slice(PREFIX_DASHBOARD.length).replace(/^\/+/, '');
      if (req.method !== 'GET') {
        sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_DASHBOARD}`));
        return true;
      }
      if (sub === 'summary') {
        sendJson(res, 200, getSummary(db, actor, query));
      } else if (sub === 'goals') {
        sendJson(res, 200, listGoals(db, actor, query));
      } else if (sub === 'plans') {
        sendJson(res, 200, listPlansForDashboard(db, actor, query));
      } else if (sub === 'trends') {
        sendJson(res, 200, getTrend(db, actor, query));
      } else if (sub === 'agent-activity') {
        sendJson(res, 200, getAgentActivity(db, actor, query));
      } else if (sub === 'agent-effectiveness') {
        sendJson(res, 200, getAgentEffectiveness(db, actor, query));
      } else if (sub === 'operational-brief') {
        sendJson(res, 200, getOperationalHeadBrief(db, actor, query, { resolveListBusinessScope, getAgentEffectiveness }));
      } else if (sub === 'agent-pipeline-overview') {
        sendJson(res, 200, getAgentPipelineOverview(db, actor, query));
      } else if (sub === 'agent-pipeline-activity') {
        sendJson(res, 200, getAgentPipelineActivity(db, actor, query));
      } else if (sub === 'agent-map') {
        sendJson(res, 200, getAgentMap(db, actor, query));
      } else if (sub === 'insights-overview') {
        sendJson(res, 200, getInsightsOverview(db, actor, query));
      } else if (sub.startsWith('insight-run/')) {
        const id = decodeURIComponent(sub.slice('insight-run/'.length));
        const detail = getInsightRunDetail(db, actor, id);
        if (!detail) {
          sendJson(res, 404, errorBody('not_found', 'No such insight review.'));
        } else {
          sendJson(res, 200, detail);
        }
      } else if (sub === 'csp-journey') {
        const journey = getCspJourney(db, actor, query);
        if (!journey) {
          sendJson(res, 404, errorBody('not_found', 'No such CSP in your business scope.'));
        } else {
          sendJson(res, 200, journey);
        }
      } else if (sub === 'sara-digest-summary') {
        sendJson(res, 200, getSaraDigestSummary(db, actor, query));
      } else if (sub === 'sara-digest-log') {
        sendJson(res, 200, getSaraDigestLog(db, actor, query));
      } else if (sub === 'eric-commission-summary') {
        sendJson(res, 200, getEricCommissionSummary(db, actor, query));
      } else if (sub === 'eric-commission-log') {
        sendJson(res, 200, getEricCommissionLog(db, actor, query));
      } else if (sub === 'eyes-inactivity-summary') {
        sendJson(res, 200, getEyesInactivitySummary(db, actor, query));
      } else if (sub === 'eyes-inactivity-log') {
        sendJson(res, 200, getEyesInactivityLog(db, actor, query));
      } else if (sub === 'message-log') {
        sendJson(res, 200, getMessageLog(db, actor, query));
      } else if (sub.startsWith('message-log/')) {
        const id = decodeURIComponent(sub.slice('message-log/'.length));
        const detail = getMessageLogDetail(db, actor, id);
        if (!detail) {
          sendJson(res, 404, errorBody('not_found', 'No such message.'));
        } else {
          sendJson(res, 200, detail);
        }
      } else {
        sendJson(res, 404, errorBody('not_found', 'No such dashboard route.'));
      }
      return true;
    } catch (err) {
      if (err instanceof AuthorizationError) {
        sendJson(res, err.status, errorBody(err.code, err.message));
        return true;
      }
      const status = err.statusCode || err.status || 400;
      const code = err.code || 'bad_request';
      sendJson(res, status, errorBody(code, err.message));
      return true;
    }
  };
}

module.exports = {
  createDashboardHandler,
  getSummary,
  getAgentActivity,
  getAgentEffectiveness,
  getAgentPipelineOverview,
  getAgentPipelineActivity,
  getAgentMap,
  getMessageLog,
  getMessageLogDetail,
  getSaraDigestSummary,
  getSaraDigestLog,
  getEricCommissionSummary,
  getEricCommissionLog,
  getEyesInactivitySummary,
  getEyesInactivityLog,
  getCspJourney,
  getInsightRunDetail,
  getInsightsOverview,
  PREFIX_DASHBOARD,
  PREFIX_SEGMENTS,
};
