'use strict';

// Lookups that answer the numbers questions people ask most, so the Workspace agent does not have to work them out from raw tables each time:
// commission (day, month, make-up), rankings of CSPs, scheme progress against targets, the RM call plan, growth and the biggest opportunities, plus a guide to
// which table holds what for everything else (it can always write its own SELECT with run_sql). Everything is read-only and scoped to one business.

const istDay = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekdayName = (iso) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(`${iso}T00:00:00Z`).getUTCDay()];
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : null);
const inr = (n) => Math.round(Number(n) || 0);

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const DEFS = [
  { name: 'data_guide', description: 'Which table holds what, with the main columns and what they mean, and which tool or SQL answers which kind of question. Read this before writing SQL with run_sql, or when a question needs data no other tool gives.', input_schema: obj({ topic: { type: 'string', description: 'optional: commission, schemes, csp, messages, calls, hierarchy, plans, data' } }) },
  { name: 'commission_summary', description: 'Commission: the estimate for one day (default the latest day with data) against the day before and the same weekday last month, the month so far against last month, the projection and target, and what the commission is made of (by product). SBI posts the real figure only after the month closes, so a day is TARA\'s estimate; say so.', input_schema: obj({ date: { type: 'string', description: 'YYYY-MM-DD, default the latest day' } }) },
  { name: 'csp_ranking', description: 'The best or worst CSPs by a measure over a period: txns, gtv, pmjjby, pmsby, apy, pmjdy, passbook or commission (the latest posted month). Filter by circle, RM or branch. Use for "top 10 CSPs", "who did no APY this month", "worst by transactions in Delhi".', input_schema: obj({ metric: { type: 'string', enum: ['txns', 'gtv', 'pmjjby', 'pmsby', 'apy', 'pmjdy', 'passbook', 'commission'] }, order: { type: 'string', enum: ['top', 'bottom'] }, days: { type: 'number', description: 'last N days with data; default the month so far' }, circle: { type: 'string' }, rm: { type: 'string' }, branch: { type: 'string' }, limit: { type: 'number' } }, ['metric']) },
  { name: 'scheme_progress', description: 'APY, PMJJBY, PMSBY and PMJDY: this month so far, against the monthly targets, and against last month, for the whole business or one circle or one RM; with the CSPs that have done none.', input_schema: obj({ circle: { type: 'string' }, rm: { type: 'string' } }) },
  { name: 'rm_plan_summary', description: 'The RM call plan for a day (default today): per RM, how many calls are planned, how many outcomes are recorded, the daily target, and the first calls with the reason for each.', input_schema: obj({ date: { type: 'string' }, rm: { type: 'string' } }) },
  { name: 'growth_summary', description: 'Who is growing and who is falling, from the growth scoring: counts by status at each level (CSP, branch, RBO, circle) for the latest month, and the nodes that degrew most.', input_schema: obj({ level: { type: 'string', enum: ['csp', 'branch', 'rbo', 'circle', 'rm'] } }) },
  { name: 'opportunities_summary', description: 'The biggest ways to earn more: each lever valued at its ceiling and at a realistic level, how many CSPs it touches, and who works it.', input_schema: obj({}) },
];

const GUIDE = {
  overview: [
    'Business data is in tables scoped by business_id; run_sql only sees this business. Dates are YYYY-MM-DD, months are "Oct-26" in src_* tables and "2026-10" in forecast/goal tables.',
    'Questions about commission -> commission_summary; ranking CSPs -> csp_ranking; scheme counts and targets -> scheme_progress; RM calls -> rm_plan_summary; growth -> growth_summary; revenue levers -> opportunities_summary; the dashboard in words -> dashboard_summary; messages -> nudges_overview / csp_agent; campaigns -> campaigns / campaign_progress; hierarchy -> hierarchy_find / hierarchy_node; health -> diagnose / data_status / database_health.',
  ],
  data: [
    'src_daily(code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm): one row per CSP per day, from the bank reports. Latest day is yesterday.',
    'src_csp(code, name, category, rm_name, district, branch_code, branch_name, state, mobile, circle): every CSP the bank knows.',
    'src_month_target / src_month_actual(code, month, pmjjby, pmsby, pmjdy, apy, passbook, rd, fd, matm, [comm_target | txn_count, txn_gtv]): monthly targets and totals.',
    'src_bc_product(code, month, product, txns, commission) and src_bc_payment(code, month, total_comm, payable_to_csp, csp_paid, penalty, pay_issue): the real commission the bank posted (its daily copy), per product and payment; only for closed months. A month can also be real because someone UPLOADED the bank\'s commission sheet on the Dashboard: that is in commission_sheet(month, filename, status active|replaced, total_inr, uploaded_at) and commission_sheet_row(sheet_id, code, product, commission_inr), and it sets forecast_month.actual_inr. Always check both before saying a month has no real commission; commission_summary lists them all in real_commission_by_month.',
    'src_scheme_snapshot(code, period_from, period_to, apy, pmjjby, pmsby): the official month-to-date scheme counts.',
  ],
  csp: [
    'micro_entrepreneur(id, external_ref = the CSP code like 1A850143, full_name, phone_e164, rm_name, status, consent fields): the partner list TARA works with. csp_branch(external_ref, branch_name, district, state, rbo, lho): where each CSP sits (lho is the circle).',
    'goal(micro_entrepreneur_id, title, target_value, progress_value, progress_pct, pace_status, period): what each CSP is asked to do this month. product_activity(id, name, kind): APY, PMJJBY, Login Days...',
  ],
  schemes: ['goal (above) holds target and progress per CSP per product; src_daily the daily counts; src_scheme_snapshot the official counts; use scheme_progress for totals.'],
  commission: [
    'forecast_daily(month, as_of, level, node_key, cum_txns, accrued_inr, projected_inr) and forecast_month(month, level, node_key, estimate_inr, actual_inr): the daily estimate and the month projection. commission_summary reads them.',
    'The commission has a steady part (average balance maintenance, rural commission) and a part that follows transactions; src_bc_product (or an uploaded commission_sheet_row) shows the split for a closed month.',
  ],
  messages: [
    'nudge(micro_entrepreneur_id, channel, what, why, scheduled_for, status, send_error, logic): one row per message planned or sent. status: planned, included_in_export (handed to the sender), sent, send_failed, withheld. agent_plan(goal_id, status, rationale, recommended_channel): the plan behind them.',
  ],
  calls: [
    'rm_daily_plan(plan_date, rm_name, external_ref, priority, rank, reasons, talk_points, status, note): the call list per RM per day. rm_day_target(plan_date, rm_name, daily_target_txns, mtd_txns...): their targets. sheet_call_log(code, call_date, status, call_type, owner, remarks): calls the RMs logged in the Calling Sheet.',
    'campaign(name, circle, dates, apy_per_day..., channels, status, kind) -> campaign_day(campaign_id, date, progress of the day; call_status, call_text when the day has AI calls) -> campaign_call(day_id, csp_code, status, result): the AI calls, one per CSP.',
  ],
  hierarchy: ['org_node(id, level, name, parent_id, csp_count) and csp_org(csp_code, circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id): the tree and where each CSP sits. context_item(kind, scope_node_id, payload): what each agent has been told. agent_input(context_item_id, node_id, note): what each agent received.'],
  plans: ['agent_plan, csp_focus_plan(focus_goal_id, focus_reason, rationale): the plan and focus per CSP; csp_product_agent(product, plan, insight): the agent of each product.'],
};

function guide(topic) {
  const t = String(topic || '').toLowerCase();
  const keys = GUIDE[t] ? [t] : Object.keys(GUIDE);
  return { topic: GUIDE[t] ? t : 'all', notes: keys.flatMap((k) => GUIDE[k]) };
}

/**
 * Every month whose real commission TARA holds, from either source: the bank's daily copy (src_bc_product) or a sheet someone uploaded on the Dashboard (commission_sheet). An uploaded
 * sheet is the more recent word for its month, and it carries the estimate TARA froze and how close it was. Oldest first.
 */
function realMonths(db, businessId) {
  const out = new Map();
  try {
    for (const r of db.prepare('SELECT month, SUM(commission) AS c FROM src_bc_product WHERE business_id = ? GROUP BY month').all(businessId)) out.set(r.month, { month: r.month, source: 'the bank report copy', actual_inr: inr(r.c) });
  } catch { /* no bank copy yet */ }
  try {
    for (const s of db.prepare("SELECT id, month, filename, total_inr, uploaded_at FROM commission_sheet WHERE business_id = ? AND status = 'active'").all(businessId)) {
      const fm = db.prepare("SELECT estimate_inr, error_pct FROM forecast_month WHERE business_id = ? AND month = ? AND level = 'business' AND node_key = 'business'").get(businessId, s.month) || {};
      const top = db.prepare('SELECT product, SUM(commission_inr) AS c FROM commission_sheet_row WHERE sheet_id = ? GROUP BY product ORDER BY c DESC LIMIT 8').all(s.id).map((p) => ({ product: p.product, inr: inr(p.c) }));
      out.set(s.month, { month: s.month, source: `an uploaded sheet (${s.filename})`, actual_inr: inr(s.total_inr), tara_estimate_inr: fm.estimate_inr ? inr(fm.estimate_inr) : null, estimate_error_pct: fm.error_pct === undefined ? null : fm.error_pct, top_products: top });
    }
  } catch { /* no sheets uploaded */ }
  const key = (m) => { const [mon, yy] = m.split('-'); return Number(yy) * 12 + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(mon); };
  return [...out.values()].sort((a, b) => key(a.month) - key(b.month));
}

function commission(db, { businessId, date = null, nowMs = Date.now() }) {
  const real = realMonths(db, businessId);
  const o = require('../jobs/commissionForecast/runner').overview(db, { businessId });
  const sep = (m) => o.months.find((x) => x.month === m);
  const latestDay = date || db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
  if (!latestDay) return { available: false, words: 'There is no daily data yet.', real_commission_by_month: real };
  const ym = latestDay.slice(0, 7);
  const monthLabel = (iso) => { const [y, m] = iso.split('-'); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]}-${y.slice(2)}`; };
  const cur = sep(monthLabel(latestDay));
  if (!cur) return { available: false, words: `There is no commission estimate for ${latestDay}.`, real_commission_by_month: real };
  const find = (m, d) => (m ? m.series.find((s) => s.date === d) : null);
  const txns = (d) => db.prepare('SELECT SUM(txn_count) AS t, SUM(txn_gtv) AS g FROM src_daily WHERE business_id = ? AND date = ?').get(businessId, d);
  const day = find(cur, latestDay);
  const prevDate = addDays(latestDay, -1);
  const prev = find(cur, prevDate) || find(sep(monthLabel(prevDate)), prevDate);
  // the same weekday last month: the nearest earlier date four or five weeks back that falls in the previous month
  const prevMonth = sep(monthLabel(addDays(`${ym}-01`, -1)));
  const sameWeekday = [28, 35].map((n) => addDays(latestDay, -n)).filter((d) => prevMonth && prevMonth.series.some((s) => s.date === d)).map((d) => ({ date: d, weekday: weekdayName(d), commission_inr: inr(find(prevMonth, d).day_inr), txns: inr(txns(d).t) }));
  const row = (d, c) => ({ date: d, weekday: weekdayName(d), commission_inr: inr(c.day_inr), txns: inr(txns(d).t), gtv_inr: inr(txns(d).g) });
  const posted = o.postmortem;
  const posts = db.prepare('SELECT product, SUM(commission) AS c FROM src_bc_product WHERE business_id = ? AND month = ? GROUP BY product ORDER BY c DESC').all(businessId, posted ? posted.month : '');
  const total = posts.reduce((n, p) => n + p.c, 0) || 1;
  const makeup = posts.slice(0, 7).map((p) => ({ product: p.product, share_pct: Math.round((p.c / total) * 1000) / 10, about_inr: inr((day.day_inr * p.c) / total) }));
  const rest = posts.slice(7).reduce((n, p) => n + p.c, 0);
  if (rest) makeup.push({ product: 'everything else', share_pct: Math.round((rest / total) * 1000) / 10, about_inr: inr((day.day_inr * rest) / total) });
  const avgSoFar = cur.accrued_inr / Math.max(1, cur.days_elapsed);
  const prevAvg = prevMonth ? (prevMonth.actual_inr || prevMonth.accrued_inr) / prevMonth.days_in_month : null;
  return {
    available: true,
    note: 'A day of commission is TARA estimate from that day of transactions; SBI posts the real figure only after the month closes, and a month is also real once its commission sheet has been uploaded. real_commission_by_month lists every month that is real, with its source.',
    real_commission_by_month: real,
    latest_real_month: real.length ? real[real.length - 1] : null,
    day: row(latestDay, day),
    previous_day: prev ? { ...row(prevDate, prev), change_pct: pct(day.day_inr, prev.day_inr) } : null,
    same_weekday_last_month: sameWeekday.map((s) => ({ ...s, change_pct: pct(day.day_inr, s.commission_inr) })),
    month: { month: cur.month, status: cur.status, days_elapsed: cur.days_elapsed, accrued_inr: inr(cur.accrued_inr), average_per_day_inr: inr(avgSoFar), projected_inr: inr(cur.projected_inr), range_inr: [inr(cur.low_inr), inr(cur.high_inr)], target_inr: o.business_target_inr, pct_of_target_projected: pct(cur.projected_inr, o.business_target_inr) === null ? null : Math.round((cur.projected_inr / o.business_target_inr) * 1000) / 10 },
    last_posted_month: posted ? { month: posted.month, actual_inr: inr(posted.actual_inr), average_per_day_inr: prevAvg ? inr(prevAvg) : null, vs_this_month_average_pct: prevAvg ? pct(avgSoFar, prevAvg) : null } : null,
    made_up_of: makeup.length ? { basis: `${posted.month} posted shares applied to the day, so approximate`, items: makeup } : null,
    biggest_changes_last_posted_month: posted ? { down: posted.down, up: posted.up } : null,
  };
}

// people say Delhi, the bank says New Delhi: match the Calling Sheet circle (csp_branch.lho) or the bank circle
const CIRCLE_MATCH = '(LOWER(c.circle) = LOWER(?) OR c.code IN (SELECT b.external_ref FROM csp_branch b WHERE LOWER(b.lho) = LOWER(?)))';

const METRIC = { txns: 'txn_count', gtv: 'txn_gtv', pmjjby: 'pmjjby', pmsby: 'pmsby', apy: 'apy', pmjdy: 'pmjdy', passbook: 'passbook' };

function ranking(db, { businessId, input }) {
  const metric = input.metric;
  const order = input.order === 'bottom' ? 'ASC' : 'DESC';
  const limit = Math.min(50, Math.max(1, Math.round(Number(input.limit) || 10)));
  const filters = []; const args = [businessId];
  if (input.circle) { filters.push(CIRCLE_MATCH); args.push(input.circle, input.circle); }
  if (input.rm) { filters.push('LOWER(c.rm_name) LIKE LOWER(?)'); args.push(`%${input.rm}%`); }
  if (input.branch) { filters.push('LOWER(c.branch_name) LIKE LOWER(?)'); args.push(`%${input.branch}%`); }
  const where = filters.length ? ` AND ${filters.join(' AND ')}` : '';
  if (metric === 'commission') {
    const m = db.prepare('SELECT month FROM src_bc_product WHERE business_id = ? GROUP BY month ORDER BY MAX(rowid) DESC LIMIT 1').get(businessId);
    if (!m) return { words: 'No posted commission yet.', rows: [] };
    const rows = db.prepare(`SELECT c.code, c.name, c.rm_name AS rm, c.branch_name AS branch, c.circle, ROUND(SUM(p.commission)) AS value FROM src_bc_product p JOIN src_csp c ON c.business_id = p.business_id AND c.code = p.code WHERE p.business_id = ? AND p.month = ?${where.replace(/^ AND /, ' AND ')} GROUP BY c.code ORDER BY value ${order} LIMIT ${limit}`).all(businessId, m.month, ...args.slice(1));
    return { metric: `commission posted for ${m.month} (INR)`, order: order === 'ASC' ? 'bottom' : 'top', rows };
  }
  const col = METRIC[metric];
  const latest = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
  if (!latest) return { words: 'No daily data yet.', rows: [] };
  const from = input.days ? addDays(latest, -(Math.max(1, Math.round(Number(input.days))) - 1)) : `${latest.slice(0, 7)}-01`;
  const rows = db.prepare(`SELECT c.code, c.name, c.rm_name AS rm, c.branch_name AS branch, c.circle, SUM(d.${col}) AS value, SUM(d.txn_count) AS txns FROM src_daily d JOIN src_csp c ON c.business_id = d.business_id AND c.code = d.code WHERE d.business_id = ? AND d.date BETWEEN ? AND ?${where} GROUP BY c.code ORDER BY value ${order}, c.code LIMIT ${limit}`).all(businessId, from, latest, ...args.slice(1));
  return { metric, from, to: latest, order: order === 'ASC' ? 'bottom' : 'top', rows };
}

function schemes(db, { businessId, input }) {
  const latest = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
  if (!latest) return { words: 'No daily data yet.' };
  const ym = latest.slice(0, 7);
  const prevYm = addDays(`${ym}-01`, -1).slice(0, 7);
  const lastMonthTo = addDays(`${ym}-01`, -1);
  const monthLabel = (iso) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(iso.slice(5, 7)) - 1]}-${iso.slice(2, 4)}`;
  const f = []; const a = [];
  if (input.circle) { f.push(CIRCLE_MATCH); a.push(input.circle, input.circle); }
  if (input.rm) { f.push('LOWER(c.rm_name) LIKE LOWER(?)'); a.push(`%${input.rm}%`); }
  const where = f.length ? ` AND ${f.join(' AND ')}` : '';
  const sums = (from, to) => db.prepare(`SELECT SUM(d.apy) apy, SUM(d.pmjjby) pmjjby, SUM(d.pmsby) pmsby, SUM(d.pmjdy) pmjdy FROM src_daily d JOIN src_csp c ON c.business_id = d.business_id AND c.code = d.code WHERE d.business_id = ? AND d.date BETWEEN ? AND ?${where}`).get(businessId, from, to, ...a);
  const sameDays = Number(latest.slice(8, 10));
  const now = sums(`${ym}-01`, latest);
  const before = sums(`${prevYm}-01`, addDays(`${prevYm}-01`, sameDays - 1));
  const tg = db.prepare(`SELECT SUM(t.apy) apy, SUM(t.pmjjby) pmjjby, SUM(t.pmsby) pmsby, SUM(t.pmjdy) pmjdy FROM src_month_target t JOIN src_csp c ON c.business_id = t.business_id AND c.code = t.code WHERE t.business_id = ? AND t.month = ?${where}`).get(businessId, monthLabel(`${ym}-01`), ...a);
  const none = (col) => db.prepare(`SELECT COUNT(*) AS n FROM src_csp c WHERE c.business_id = ?${where} AND COALESCE((SELECT SUM(d.${col}) FROM src_daily d WHERE d.business_id = c.business_id AND d.code = c.code AND d.date BETWEEN ? AND ?), 0) = 0`).get(businessId, ...a, `${ym}-01`, latest).n;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM src_csp c WHERE c.business_id = ?${where}`).get(businessId, ...a).n;
  const out = {};
  for (const k of ['apy', 'pmjjby', 'pmsby', 'pmjdy']) out[k] = { month_so_far: inr(now[k]), same_days_last_month: inr(before[k]), change_pct: pct(now[k], before[k]), monthly_target: tg && tg[k] !== null ? inr(tg[k]) : null, pct_of_target: tg && tg[k] ? Math.round((now[k] / tg[k]) * 1000) / 10 : null, csps_with_none: none(k) };
  return { scope: input.circle || input.rm || 'whole business', data_to: latest, csps: total, last_month_to_date_compared: `${prevYm}-01 to ${addDays(`${prevYm}-01`, sameDays - 1)}`, schemes: out, last_month_end: lastMonthTo };
}

function rmPlan(db, { businessId, input, nowMs = Date.now() }) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) ? input.date : istDay(nowMs);
  const f = input.rm ? ' AND LOWER(rm_name) LIKE LOWER(?)' : '';
  const a = input.rm ? [`%${input.rm}%`] : [];
  const targets = db.prepare(`SELECT rm_name, is_working_day, day_note, daily_target_txns, daily_target_inr, mtd_txns, csp_count, calls_planned FROM rm_day_target WHERE business_id = ? AND plan_date = ?${f}`).all(businessId, date, ...a);
  const rows = db.prepare(`SELECT rm_name, COUNT(*) AS calls, SUM(CASE WHEN status <> 'open' THEN 1 ELSE 0 END) AS outcomes, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done, SUM(CASE WHEN status = 'unreachable' THEN 1 ELSE 0 END) AS unreachable, SUM(CASE WHEN status = 'promised' THEN 1 ELSE 0 END) AS promised FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?${f} GROUP BY rm_name`).all(businessId, date, ...a);
  const first = db.prepare(`SELECT rm_name, csp_name, priority, reasons, status FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?${f} AND rank <= 3 ORDER BY rm_name, rank`).all(businessId, date, ...a).map((r) => ({ rm: r.rm_name, csp: r.csp_name, priority: r.priority, status: r.status, why: (() => { try { return JSON.parse(r.reasons).slice(0, 2); } catch { return []; } })() }));
  return { date, per_rm: rows.map((r) => ({ ...r, target: targets.find((t) => t.rm_name === r.rm_name) || null })), first_calls: first, words: rows.length ? undefined : `No RM call plan for ${date}.` };
}

function growth(db, { businessId, input }) {
  const month = db.prepare('SELECT MAX(month) AS m FROM growth_score WHERE business_id = ?').get(businessId).m;
  if (!month) return { words: 'No growth scoring yet.' };
  const levels = input.level ? [input.level] : ['csp', 'branch', 'rbo', 'circle', 'rm'];
  const out = {};
  for (const l of levels) {
    out[l] = { counts: Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM growth_score WHERE business_id = ? AND month = ? AND level = ? GROUP BY status').all(businessId, month, l).map((r) => [r.status, r.n])),
      degrowing_most: db.prepare("SELECT node_name AS name, ROUND(growth_pct, 1) AS growth_pct, ROUND(delta) AS delta_inr FROM growth_score WHERE business_id = ? AND month = ? AND level = ? AND growth_pct IS NOT NULL ORDER BY delta ASC LIMIT 5").all(businessId, month, l) };
  }
  return { month, levels: out };
}

function opportunities(db, { businessId }) {
  const o = require('../jobs/opportunities/runner').overview(db, { businessId });
  return { as_of: o.as_of, addressable_inr: o.addressable_inr, levers: (o.levers || []).slice(0, 10).map((l) => ({ lever: l.title, ceiling_inr_per_month: inr(l.monthly_inr), realistic_inr_per_month: inr(l.realistic_inr), csps: l.csp_count, how: l.how || undefined, worked_by: l.worked_by && l.worked_by.who })) };
}

/** Returns { result, step } or null when the name is not one of these tools. */
function execute(ctx, name, input, { business }) {
  const { db } = ctx;
  const step = (title, detail) => ({ kind: 'lookup', title, detail: String(detail || '').slice(0, 1500) });
  const b = business.id;
  switch (name) {
    case 'data_guide': { const g = guide(input.topic); return { result: g, step: step('Read the guide to the data', `topic: ${g.topic}`) }; }
    case 'commission_summary': { const r = commission(db, { businessId: b, date: /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) ? input.date : null }); return { result: r, step: step('Worked out the commission', r.available ? `${r.day.date}: INR ${r.day.commission_inr}${r.previous_day ? `, ${r.previous_day.change_pct}% against the day before` : ''}` : r.words) }; }
    case 'csp_ranking': { const r = ranking(db, { businessId: b, input }); return { result: r, step: step(`Ranked CSPs by ${input.metric}`, (r.rows || []).slice(0, 5).map((x) => `${x.name}: ${x.value}`).join('\n') || r.words) }; }
    case 'scheme_progress': { const r = schemes(db, { businessId: b, input }); return { result: r, step: step('Checked scheme progress', r.schemes ? Object.entries(r.schemes).map(([k, v]) => `${k.toUpperCase()}: ${v.month_so_far}${v.monthly_target ? ` of ${v.monthly_target}` : ''}`).join('\n') : r.words) }; }
    case 'rm_plan_summary': { const r = rmPlan(db, { businessId: b, input }); return { result: r, step: step('Looked at the RM call plan', `${r.date}: ${r.per_rm.map((x) => `${x.rm_name} ${x.calls} calls`).join(', ') || 'none'}`) }; }
    case 'growth_summary': { const r = growth(db, { businessId: b, input }); return { result: r, step: step('Read the growth scoring', r.month ? `month ${r.month}` : r.words) }; }
    case 'opportunities_summary': { const r = opportunities(db, { businessId: b }); return { result: r, step: step('Read the revenue opportunities', `${(r.levers || []).length} levers`) }; }
    default: return null;
  }
}

module.exports = { DEFS, execute, guide, commission, realMonths, ranking, schemes, rmPlan, growth, opportunities };
