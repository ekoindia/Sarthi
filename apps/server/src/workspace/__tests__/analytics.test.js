'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const analytics = require('../analytics');
const tools = require('../tools');

const OP = { role: 'operator', businessId: null, userId: 'op1' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'B1', 'Biz', ?, 'x', ?, 'x')").run(t, t);
  const csp = db.prepare("INSERT INTO src_csp (business_id, code, name, category, rm_name, district, branch_code, branch_name, state, mobile, circle, synced_at) VALUES ('b1', ?, ?, 'x', ?, 'd', '1', 'BR', 's', '9', ?, 1)");
  csp.run('1A1', 'Asha', 'Amuda', 'Delhi'); csp.run('1A2', 'Anil', 'Amuda', 'Delhi'); csp.run('1A3', 'Bela', 'Rohit', 'Patna');
  const day = db.prepare("INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES ('b1', ?, ?, ?, ?, 0, ?, 0, ?, ?, 0)");
  day.run('1A1', '2026-10-26', 1, 2, 1, 50, 5000); day.run('1A1', '2026-10-27', 0, 1, 0, 40, 4000);
  day.run('1A2', '2026-10-26', 0, 0, 0, 5, 500); day.run('1A2', '2026-10-27', 0, 0, 0, 5, 500);
  day.run('1A3', '2026-10-27', 2, 2, 2, 100, 9000);
  db.prepare("INSERT INTO src_month_target (business_id, code, month, pmjjby, pmsby, pmjdy, apy, passbook, rd, fd, matm, comm_target) VALUES ('b1', '1A1', 'Oct-26', 10, 20, 0, 5, 0, 0, 0, 0, 0)").run();
  return db;
}

test('csp_ranking: bottom by transactions, filtered by circle and RM', () => {
  const db = seed();
  const r = analytics.ranking(db, { businessId: 'b1', input: { metric: 'txns', order: 'bottom', limit: 2 } });
  assert.equal(r.rows[0].name, 'Anil');
  assert.equal(r.rows[0].value, 10);
  const delhi = analytics.ranking(db, { businessId: 'b1', input: { metric: 'txns', order: 'top', circle: 'delhi' } });
  assert.deepEqual(delhi.rows.map((x) => x.code), ['1A1', '1A2']);
  const rm = analytics.ranking(db, { businessId: 'b1', input: { metric: 'gtv', rm: 'rohit' } });
  assert.deepEqual(rm.rows.map((x) => x.code), ['1A3']);
});

test('scheme_progress: month so far against the target, and who did none', () => {
  const db = seed();
  const r = analytics.schemes(db, { businessId: 'b1', input: { circle: 'Delhi' } });
  assert.equal(r.data_to, '2026-10-27');
  assert.equal(r.schemes.pmsby.month_so_far, 3);
  assert.equal(r.schemes.pmsby.monthly_target, 20);
  assert.equal(r.schemes.pmsby.pct_of_target, 15);
  assert.equal(r.schemes.pmjjby.csps_with_none, 1);
});

test('rm_plan_summary and growth/opportunities answer plainly when nothing exists yet', () => {
  const db = seed();
  assert.match(analytics.rmPlan(db, { businessId: 'b1', input: { date: '2026-10-27' } }).words, /No RM call plan/);
  assert.match(analytics.growth(db, { businessId: 'b1', input: {} }).words, /No growth scoring/);
  assert.equal(analytics.opportunities(db, { businessId: 'b1' }).levers.length, 0);
});

test('data_guide tells which table holds what, and every tool is reachable through the bound conversation', async () => {
  const db = seed();
  assert.ok(analytics.guide('messages').notes.some((n) => /nudge/.test(n)));
  assert.ok(analytics.guide('nothing').notes.length > 5);
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s1', 'b1', 't', 'op1', 1, 1)").run();
  db.prepare("INSERT INTO workspace_run (id, session_id, status, started_by, started_at) VALUES ('r1', 's1', 'running', 'op1', 1)").run();
  const ctx = { db, actor: OP, session: { business_id: 'b1' }, sessionId: 's1', runId: 'r1', access: 'full' };
  const names = tools.toolDefs(OP, ctx.session, 'full').map((d) => d.name);
  for (const n of ['commission_summary', 'csp_ranking', 'scheme_progress', 'rm_plan_summary', 'growth_summary', 'opportunities_summary', 'data_guide', 'run_sql']) assert.ok(names.includes(n), n);
  const out = await tools.execute(ctx, 'csp_ranking', { metric: 'apy', order: 'top', limit: 1 });
  assert.equal(out.result.rows[0].code, '1A3');
  const none = await tools.execute(ctx, 'commission_summary', {});
  assert.equal(none.result.available, false);
});

test('circle filters match the Calling Sheet name as well as the bank name (Delhi vs New Delhi)', () => {
  const db = seed();
  db.prepare("UPDATE src_csp SET circle = 'New Delhi' WHERE code IN ('1A1', '1A2')").run();
  db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('1A1', 'Asha', '1', 'BR', 'd', 's', 'r', 'Delhi', 't'), ('1A2', 'Anil', '1', 'BR', 'd', 's', 'r', 'Delhi', 't')").run();
  const r = analytics.ranking(db, { businessId: 'b1', input: { metric: 'txns', circle: 'Delhi' } });
  assert.deepEqual(r.rows.map((x) => x.code).sort(), ['1A1', '1A2']);
  assert.equal(analytics.schemes(db, { businessId: 'b1', input: { circle: 'Delhi' } }).csps, 2);
});

test('DOING: the agent can propose and an operator approve an RM call result, a holiday, a recompute and an AI-calling day cancellation', async () => {
  const crypto = require('node:crypto');
  const { route } = require('../index');
  const db = seed();
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s1', 'b1', 't', 'op1', 1, 1)").run();
  db.prepare("INSERT INTO workspace_run (id, session_id, status, started_by, started_at) VALUES ('r1', 's1', 'running', 'op1', 1)").run();
  db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
              VALUES ('p1', 'b1', '2026-10-28', 'Amuda', '1A1', 'Asha', 1, 'urgent', 1, 1, 1, '[]', '[]', 'hi', 'open', 1)`).run();
  const ld = require('../../loginDay/store').createLoginDay(db, { businessId: 'b1', circle: 'Delhi', loginDate: '2099-01-01', callDate: '2099-01-01', schemeText: 'APY', userId: 'op1' });
  const ctx = { db, actor: OP, session: { business_id: 'b1' }, sessionId: 's1', runId: 'r1', access: 'full' };
  let n = 0;
  const approve = async (input) => {
    n += 1; // at most three proposals per run: each one here is its own run
    db.prepare("INSERT INTO workspace_run (id, session_id, status, started_by, started_at) VALUES (?, 's1', 'running', 'op1', 1)").run(`rx${n}`);
    const p = (await tools.execute({ ...ctx, runId: `rx${n}` }, 'propose_fix', input)).result.proposal_id;
    const r = await route({ db, actor: OP, deps: {}, baseUrl: 'x' }, 'POST', `/proposals/${p}/approve`, {}, {});
    assert.equal(r.status, 200); assert.equal(r.body.status, 'applied', JSON.stringify(r.body));
  };
  await approve({ fix: 'record_rm_outcome', csp_code: '1A1', date: '2026-10-28', status: 'promised', note: 'will do 2 APY', reason: 'RM said so' });
  assert.equal(db.prepare("SELECT status FROM rm_daily_plan WHERE id = 'p1'").get().status, 'promised');
  await approve({ fix: 'add_holiday', date: '2026-11-01', name: 'State day', reason: 'bank closed' });
  assert.equal(db.prepare("SELECT name FROM working_holiday WHERE date = '2026-11-01'").get().name, 'State day');
  await approve({ fix: 'refresh_analytics', reason: 'new data' });
  await approve({ fix: 'cancel_login_day', id: ld.id, reason: 'not needed' });
  assert.equal(db.prepare('SELECT call_status AS status FROM campaign_day WHERE id = ?').get(ld.id).status, 'cancelled');
});

test('a month is real when the bank report copy holds it OR a commission sheet was uploaded: the assistant is told about both, with the estimate error, so it never says October is missing', () => {
  const db = seed();
  const bc = db.prepare("INSERT INTO src_bc_product (business_id, code, month, product, txns, commission) VALUES ('b1', '1A1', ?, ?, 0, ?)");
  bc.run('Aug-26', 'AEPS ONUS WITHDRAWAL', 700); bc.run('Sep-26', 'AEPS ONUS WITHDRAWAL', 800);
  db.prepare("INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at, actual_inr, error_pct, actual_at) VALUES ('b1', 'Oct-26', 'business', 'business', 1000, 1, 1030, -2.91, 2)").run();
  db.prepare("INSERT INTO commission_sheet (id, business_id, month, filename, status, rows, csps, total_inr, mapping, uploaded_by, uploaded_at) VALUES ('s1', 'b1', 'Oct-26', 'oct.xlsx', 'active', 2, 1, 1030, '{}', 'u', 1)").run();
  db.prepare("INSERT INTO commission_sheet (id, business_id, month, filename, status, rows, csps, total_inr, mapping, uploaded_by, uploaded_at) VALUES ('s0', 'b1', 'Oct-26', 'old.xlsx', 'replaced', 1, 1, 5, '{}', 'u', 0)").run();
  const row = db.prepare('INSERT INTO commission_sheet_row (sheet_id, code, product, commission_inr) VALUES (?, ?, ?, ?)');
  row.run('s1', '1A1', 'AVERAGE BALANCE MAINTENANCE', 800); row.run('s1', '1A1', 'AEPS ONUS WITHDRAWAL', 230);
  const real = analytics.realMonths(db, 'b1');
  assert.deepEqual(real.map((m) => m.month), ['Aug-26', 'Sep-26', 'Oct-26'], 'oldest first, October included');
  const oct = real[2];
  assert.match(oct.source, /uploaded sheet \(oct\.xlsx\)/, 'the active sheet, not the replaced one');
  assert.equal(oct.actual_inr, 1030);
  assert.equal(oct.tara_estimate_inr, 1000);
  assert.equal(oct.estimate_error_pct, -2.91);
  assert.deepEqual(oct.top_products.map((p) => p.product), ['AVERAGE BALANCE MAINTENANCE', 'AEPS ONUS WITHDRAWAL']);
  assert.match(real[1].source, /bank report copy/);
  assert.ok(analytics.guide('commission').notes.some((n) => /commission_sheet/.test(n)), 'the data guide names the uploaded sheets');
  const r = analytics.commission(db, { businessId: 'b1' });
  assert.equal(r.real_commission_by_month.length, 3, 'present even when no estimate exists for the latest day');
});
