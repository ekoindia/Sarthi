'use strict';

// Fixing things for a business from the Workspace: look for what is wrong (diagnose), then apply a repair the person approves (apply).
// Repairs are the same moves an operator would make by hand, each one narrow and reversible in effect: put failed-but-unsent messages
// back in the queue, plan some CSPs again, take an instruction back. Nothing here edits TARA's software; for that the agent says exactly
// what needs changing instead.

const instructions = require('../org/instructions');
const { cspsUnder } = require('../sourceSync/orgMap');

const FIXES = ['requeue_failed_messages', 'replan', 'withdraw_instruction', 'run_source_sync', 'refresh_analytics', 'record_rm_outcome', 'add_holiday', 'remove_holiday', 'cancel_login_day'];
const istDay = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function csps(db, businessId, circle) {
  if (!circle) return null;
  return new Set(db.prepare(`SELECT m.id FROM micro_entrepreneur m JOIN csp_branch b ON b.external_ref = m.external_ref WHERE m.business_id = ? AND m.deleted_at IS NULL AND b.lho = ?`).all(businessId, circle).map((r) => r.id));
}

/** Has the data of the day arrived? TARA copy against the database on the rack, and the last syncs. */
function dataStatus(db, { businessId, nowMs = Date.now() }) {
  const sourcePath = process.env.OPS_SOURCE_DB || '/app/data/ops_feed/csp_data.db';
  const ours = db.prepare('SELECT MAX(date) AS d, COUNT(*) AS n FROM src_daily WHERE business_id = ?').get(businessId);
  let theirs = null; let mirrorAt = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const src = new DatabaseSync(sourcePath, { readOnly: true });
    theirs = src.prepare("SELECT MAX(date) AS d FROM daily_ftd WHERE date >= '2026-01-01'").get().d;
    src.close();
    mirrorAt = require('node:fs').statSync(sourcePath).mtimeMs;
  } catch { /* the mirror is not readable here */ }
  const ist = (ms) => `${new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')} IST`;
  const runs = db.prepare('SELECT trigger, status, started_at, error FROM source_sync_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 4').all(businessId)
    .map((r) => ({ trigger: r.trigger, status: r.status, started: ist(r.started_at), error: r.error || null }));
  const yesterday = istDay(nowMs - 86400000);
  const behind = Boolean(theirs && (!ours.d || String(theirs) > String(ours.d)));
  const arrived = Boolean(ours.d && String(ours.d) >= yesterday);
  return {
    tara_has_data_up_to: ours.d || null, tara_rows: ours.n, rack_has_data_up_to: theirs, rack_copy_updated: mirrorAt ? ist(mirrorAt) : null,
    expected_by_now: yesterday, arrived, tara_is_behind_the_rack: behind, last_syncs: runs,
    words: !ours.d ? 'TARA holds no daily data yet.'
      : arrived ? `Data of ${yesterday} is in TARA (latest ${ours.d}).`
        : behind ? `The rack has ${theirs} but TARA only has ${ours.d}: a sync will bring it in.`
          : `Neither TARA (${ours.d}) nor the rack has ${yesterday} yet: the bank reports have not arrived on the rack, so there is nothing to sync.`,
  };
}

/** How sound the database is: tables without a primary key, links not declared as foreign keys, rows pointing at nothing. */
function databaseHealth(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const noPk = []; let links = 0; let declared = 0; const undeclared = [];
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    if (!cols.some((c) => c.pk)) noPk.push(t);
    const fks = new Set(db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.from));
    for (const c of cols) if (c.name !== 'id' && /_id$/.test(c.name)) { links += 1; if (fks.has(c.name)) declared += 1; else undeclared.push(`${t}.${c.name}`); }
  }
  const orphans = db.prepare('PRAGMA foreign_key_check').all();
  const by = {};
  for (const o of orphans) { const k = `${o.table} -> ${o.parent}`; by[k] = (by[k] || 0) + 1; }
  return { tables: tables.length, tables_without_primary_key: noPk, id_columns: links, declared_foreign_keys: declared, not_declared: undeclared.slice(0, 20), rows_pointing_at_nothing: orphans.length, where: by };
}

/** What is wrong right now, with the repair that fits each finding. */
function diagnose(db, { businessId, circle = null, nowMs = Date.now() }) {
  const today = istDay(nowMs);
  const from = addDays(today, -1);
  const inScope = csps(db, businessId, circle);
  const keep = (id) => !inScope || inScope.has(id);
  const findings = [];

  const data = dataStatus(db, { businessId, nowMs });
  if (!data.arrived) findings.push({ key: 'data_late', what: data.words, detail: data, fix: data.tara_is_behind_the_rack ? { fix: 'run_source_sync' } : null, note: data.tara_is_behind_the_rack ? null : 'The bank reports land on the rack first (about 08:00 to 10:00). If they are late there, TARA can only wait; the catch-up check runs every 30 minutes.' });
  const failed = db.prepare(`SELECT n.id, n.micro_entrepreneur_id AS me, n.channel, n.scheduled_for AS day, n.send_error AS err, n.sent_at, p.superseded_by, p.acknowledged_at,
                                    EXISTS (SELECT 1 FROM nudge g WHERE g.micro_entrepreneur_id = n.micro_entrepreneur_id AND g.channel = n.channel AND g.scheduled_for = n.scheduled_for AND g.status IN ('planned','included_in_export','sent','withheld')) AS replaced
                               FROM nudge n LEFT JOIN agent_plan p ON p.id = n.agent_plan_id WHERE n.business_id = ? AND n.status = 'send_failed' AND n.scheduled_for >= ?`).all(businessId, from).filter((r) => keep(r.me));
  if (failed.length) {
    const lost = failed.filter((r) => !r.replaced && !r.sent_at && !r.superseded_by && r.acknowledged_at);
    const byErr = {};
    for (const r of failed) { const k = String(r.err || 'no reason recorded').slice(0, 90); byErr[k] = (byErr[k] || 0) + 1; }
    findings.push({ key: 'failed_messages', what: `${failed.length} message${failed.length === 1 ? '' : 's'} marked failed since ${from}; ${lost.length} of them never reached the CSP and have no replacement`, reasons: byErr, fix: lost.length ? { fix: 'requeue_failed_messages', circle } : null });
  }

  const noGoal = db.prepare(`SELECT m.id, m.external_ref AS code FROM micro_entrepreneur m WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active'
                               AND NOT EXISTS (SELECT 1 FROM goal g WHERE g.micro_entrepreneur_id = m.id AND g.status = 'active' AND g.deleted_at IS NULL)`).all(businessId).filter((r) => keep(r.id));
  if (noGoal.length) findings.push({ key: 'no_goals', what: `${noGoal.length} active CSP${noGoal.length === 1 ? ' has' : 's have'} no goal, so nothing is planned for them`, examples: noGoal.slice(0, 8).map((r) => r.code), fix: null, note: 'Goals come from the scheme sheet sync; they cannot be invented here. Check that the CSP is in the sheet.' });

  const stale = db.prepare(`SELECT n.id, n.micro_entrepreneur_id AS me FROM nudge n JOIN agent_plan p ON p.id = n.agent_plan_id WHERE n.business_id = ? AND n.status = 'planned' AND n.scheduled_for >= ? AND (p.superseded_by IS NOT NULL OR p.acknowledged_at IS NULL)`).all(businessId, from).filter((r) => keep(r.me));
  if (stale.length) findings.push({ key: 'stale_plans', what: `${stale.length} lined-up message${stale.length === 1 ? ' belongs' : 's belong'} to a plan that was replaced or not approved, so they will not go out`, fix: { fix: 'replan', circle } });

  const open = db.prepare(`SELECT c.id, c.payload, c.valid_until, n.name AS part FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
                            WHERE c.business_id = ? AND c.kind = 'instruction' AND (c.valid_until IS NULL OR c.valid_until >= ?)`).all(businessId, nowMs);
  for (const i of open) {
    let p = {}; try { p = JSON.parse(i.payload); } catch { /* ignore */ }
    if (p.directive && p.directive !== 'info' && !p.until) findings.push({ key: 'open_instruction', what: `The ${p.directive}${p.product ? ` ${p.product}` : ''} instruction at ${i.part || 'a CSP'} has no end date and keeps running`, text: String(p.text || '').slice(0, 140), fix: { fix: 'withdraw_instruction', id: i.id } });
  }

  const cancelled = db.prepare(`SELECT c.name, COUNT(*) AS n FROM campaign c JOIN campaign_day d ON d.campaign_id = c.id WHERE c.business_id = ? AND c.status = 'active' AND c.kind = 'scheme_push' AND d.call_status = 'cancelled' GROUP BY c.id`).all(businessId);
  for (const c of cancelled) findings.push({ key: 'campaign_calls_cancelled', what: `The active campaign "${c.name}" has ${c.n} AI call day${c.n === 1 ? '' : 's'} cancelled, so it runs on messages only`, fix: null, note: 'To add AI calls again, start a new campaign with both channels (propose_campaign) after cancelling this one.' });

  return { circle: circle || 'all circles', today, findings, healthy: findings.length === 0 };
}

/** Apply one repair. Returns { ok, words } or { error }. */
async function apply(db, { fix, args = {}, businessId, actor }) {
  if (!FIXES.includes(fix)) return { error: 'Unknown fix.' };
  const nowMs = Date.now();
  const today = istDay(nowMs);
  const inScope = csps(db, businessId, args.circle || null);
  if (fix === 'requeue_failed_messages') {
    const rows = db.prepare(`SELECT n.id, n.micro_entrepreneur_id AS me FROM nudge n JOIN agent_plan p ON p.id = n.agent_plan_id
                              WHERE n.business_id = ? AND n.status = 'send_failed' AND n.sent_at IS NULL AND n.scheduled_for >= ? AND p.superseded_by IS NULL AND p.acknowledged_at IS NOT NULL
                                AND NOT EXISTS (SELECT 1 FROM nudge g WHERE g.micro_entrepreneur_id = n.micro_entrepreneur_id AND g.channel = n.channel AND g.scheduled_for = n.scheduled_for AND g.status IN ('planned','included_in_export','sent','withheld'))`).all(businessId, addDays(today, -1)).filter((r) => !inScope || inScope.has(r.me));
    const up = db.prepare("UPDATE nudge SET status = 'planned', send_error = NULL, retry_count = retry_count + 1, updated_at = ?, updated_by = ? WHERE id = ? AND status = 'send_failed'");
    let n = 0;
    for (const r of rows) n += up.run(nowMs, `workspace:${actor}`, r.id).changes;
    return { ok: true, words: `Put ${n} unsent message${n === 1 ? '' : 's'} back in the queue; the sender picks them up on its next pass.` };
  }
  if (fix === 'refresh_analytics') {
    // the jobs that read the daily data: growth, opportunities, commission forecast, impact, the month plan and the campaign day numbers
    const ran = [];
    const run = (label, f) => { try { f(); ran.push(label); } catch (e) { ran.push(`${label} (failed: ${String(e.message).slice(0, 60)})`); } };
    run('growth scoring', () => require('../jobs/growthScoring/runner').runGrowthScoring(db, { businessId, trigger: 'manual' }));
    run('opportunities', () => require('../jobs/opportunities/runner').runOpportunities(db, { businessId, trigger: 'manual' }));
    run('commission forecast', () => require('../jobs/commissionForecast/runner').runCommissionForecast(db, { businessId, trigger: 'manual' }));
    run('impact', () => require('../org/impact').refresh(db, businessId));
    run('month plan', () => require('../org/monthPlan').refresh(db, businessId));
    run('campaign days', () => require('../org/campaign').refreshAll(db, businessId));
    return { ok: true, words: `Recomputed from the latest data: ${ran.join(', ')}.` };
  }
  if (fix === 'record_rm_outcome') {
    const row = db.prepare('SELECT id, rm_name FROM rm_daily_plan WHERE business_id = ? AND external_ref = ? AND plan_date = ?').get(businessId, String(args.csp_code || ''), String(args.date || istDay(nowMs)));
    if (!row) return { error: 'There is no RM call planned for that CSP on that day.' };
    const r = require('../jobs/rmPlan/runner').recordOutcome(db, { businessId, rmName: row.rm_name, id: row.id, status: String(args.status || ''), note: args.note || null });
    return r.error ? { error: r.error } : { ok: true, words: `Recorded the call to ${args.csp_code} as ${args.status}${args.note ? ` (${args.note})` : ''}.` };
  }
  if (fix === 'add_holiday' || fix === 'remove_holiday') {
    const rm = require('../jobs/rmPlan/runner');
    const r = fix === 'add_holiday' ? rm.addHoliday(db, { businessId, date: args.date, name: args.name, actor }) : rm.removeHoliday(db, { businessId, date: args.date });
    return r.error ? { error: r.error } : { ok: true, words: fix === 'add_holiday' ? `Marked ${args.date} as a holiday (${args.name}); RM plans and the projection treat it as a rest day.` : `Removed the holiday on ${args.date}.` };
  }
  if (fix === 'cancel_login_day') {
    const ld = db.prepare('SELECT d.id, cp.circle, d.date AS call_date FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE d.id = ? AND cp.business_id = ? AND d.call_status IS NOT NULL').get(String(args.id || ''), businessId);
    if (!ld) return { error: 'There is no such AI-calling day in this business.' };
    const n = require('../loginDay/store').cancelLoginDay(db, ld.id);
    return n ? { ok: true, words: `Cancelled the AI calls for ${ld.circle} on ${ld.call_date}. Calls already handed to the voice platform cannot be recalled.` } : { error: 'That day is already done or cancelled.' };
  }
  if (fix === 'withdraw_instruction') {
    const r = instructions.withdraw(db, { businessId, id: String(args.id || '') });
    return r.error ? { error: r.error } : { ok: true, words: 'Took the instruction back. Agents stop following it from their next plan; messages it held stay held.' };
  }
  if (fix === 'run_source_sync') {
    const { runSourceSync } = require('../sourceSync');
    const r = runSourceSync(db, { businessId, trigger: 'manual', nowMs });
    if (r.status && r.status !== 'completed') return { error: `The sync ended as ${r.status}${r.error ? `: ${r.error}` : ''}.` };
    const d = dataStatus(db, { businessId, nowMs });
    return { ok: true, words: `Synced from the rack. TARA now has data up to ${d.tara_has_data_up_to} (${d.tara_rows} daily rows).` };
  }
  // replan: plan the goals of these CSPs again now (the same path the daily plan and a new instruction use)
  const { AgentEngine, SqliteAgentDataStore } = require('../agent');
  const settingsModule = require('../settings');
  const engine = new AgentEngine({ store: new SqliteAgentDataStore(db, businessId, actor || 'operator'), settings: { get: (k) => settingsModule.appSettings.get(db, k) }, secrets: settingsModule.secrets.createSecretStore() });
  const goals = db.prepare("SELECT g.id, g.micro_entrepreneur_id AS me FROM goal g WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL").all(businessId).filter((g) => !inScope || inScope.has(g.me));
  for (const g of goals) engine.markDirty(g.id);
  await engine.drain(today);
  return { ok: true, words: `Planned ${goals.length} goal${goals.length === 1 ? '' : 's'} again${args.circle ? ` for ${args.circle}` : ''}.` };
}

module.exports = { diagnose, apply, dataStatus, databaseHealth, FIXES, cspsUnder };
