'use strict';

// The two mails each RM gets every working day, one each, written from TARA's own data:
//   morning  what today asks of YOU: your target, how many calls, who to call first and why (the agent's reasons included), what to say.
//   noon     what happened on YOUR plan yesterday: calls marked and not marked, transactions of your CSPs against your target, and a request to say why
//            where it fell short, with a button that brings the answer back into TARA.
// It only builds the mails. The rack email sender (senders/daily_rm_mails.py) fetches them and sends them, one mail per RM.
// RM addresses come from the hierarchy contacts (org_contact, role 'rm'); an RM with no address is listed as skipped, never guessed.

const mailReply = require('../mailReply');
const calendar = require('../jobs/rmPlan/calendar');

const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (d) => { const t = new Date(`${d}T00:00:00Z`); return `${DOW[t.getUTCDay()]} ${t.getUTCDate()} ${t.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`; };
const fmt = (n) => Math.round(n).toLocaleString('en-IN');
const inr = (n) => `₹${fmt(n)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };
const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

const T = 'font-size:13px;border:1px solid #d7dce3;padding:5px 8px;vertical-align:top;';
const WRAP = (inner) => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:720px">${inner}</div>`;
const button = (url, label) => `<p style="margin:16px 0"><a href="${esc(url)}" style="background:#0a84c6;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:bold">${esc(label)}</a></p>`;

function rmContacts(db, businessId) {
  const rows = safe(() => db.prepare("SELECT name, email FROM org_contact WHERE business_id = ? AND role = 'rm' AND email LIKE '%@%'").all(businessId), []);
  const m = new Map();
  for (const r of rows) m.set(String(r.name || '').trim().toLowerCase(), String(r.email).split(',')[0].trim());
  return m;
}

function rmNames(db, businessId, day) {
  return db.prepare('SELECT DISTINCT rm_name FROM rm_day_target WHERE business_id = ? AND plan_date = ? ORDER BY rm_name').all(businessId, day).map((r) => r.rm_name);
}

// ---- the RM's share of the team's monthly plan (the same plan file the kiosk team's daily report uses, reports/plans/<month>.json) ----
// Each RM's share of every line is what their CSPs did last month out of all CSPs (by the bank's daily report), so the RMs' numbers add up to the team's plan.
const PLAN_KEYS = [['txns', 'Transactions'], ['pmjdy', 'PMJDY (new accounts)'], ['apy', 'APY (pension)'], ['pmjjby', 'PMJJBY (life insurance)'], ['pmsby', 'PMSBY (accident insurance)']];
const ZERO = () => ({ txns: 0, pmjdy: 0, apy: 0, pmjjby: 0, pmsby: 0 });
const verdict = (actual, plan) => {
  if (!plan) return '';
  const pct = Math.round((actual / plan) * 100);
  return `<span style="color:${pct >= 100 ? '#15803d' : pct >= 90 ? '#b45309' : '#b91c1c'};font-weight:bold">${pct}%</span>`;
};

function rmSums(db, businessId, rm, from, to) {
  const r = safe(() => db.prepare(`SELECT COUNT(*) AS rows_, SUM(d.txn_count) AS txns, SUM(d.pmjdy) AS pmjdy, SUM(d.apy) AS apy, SUM(d.pmjjby) AS pmjjby, SUM(d.pmsby) AS pmsby
      FROM src_daily d JOIN micro_entrepreneur me ON me.external_ref = d.code AND me.business_id = d.business_id
     WHERE d.business_id = ? AND d.date >= ? AND d.date <= ? AND me.rm_name = ? AND me.deleted_at IS NULL`).get(businessId, from, to, rm), null);
  if (!r || !r.rows_) return null;
  return { txns: r.txns || 0, pmjdy: r.pmjdy || 0, apy: r.apy || 0, pmjjby: r.pmjjby || 0, pmsby: r.pmsby || 0 };
}

function rmPlanShare(db, businessId, rm, today) {
  const plan = safe(() => require('./dailyLeaderReport').loadPlan(today.slice(0, 7)), null);
  // share from last month; if last month has no figures, the 30 days before today
  const first = `${today.slice(0, 7)}-01`;
  let from = `${addDays(first, -1).slice(0, 7)}-01`;
  let to = addDays(first, -1);
  let all = safe(() => db.prepare('SELECT COUNT(*) AS n, SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ?').get(businessId, from, to), null);
  if (!all || !all.n) {
    from = addDays(today, -30); to = addDays(today, -1);
    all = safe(() => db.prepare('SELECT COUNT(*) AS n, SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ?').get(businessId, from, to), null);
  }
  const mine = rmSums(db, businessId, rm, from, to) || ZERO();
  const share = {};
  for (const [k] of PLAN_KEYS) share[k] = all && all[k] > 0 ? mine[k] / all[k] : 0;
  const scale = (d) => { const o = {}; for (const [k] of PLAN_KEYS) o[k] = Math.round((d[k] || 0) * share[k]); return o; };
  const latest = safe(() => db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ? AND date < ?').get(businessId, today).d, null);
  return {
    plan,
    share,
    from,
    to,
    mine,
    reportDay: latest,
    day: (date) => { const d = plan && plan.days.find((x) => x.date === date); return d ? scale(d) : null; },
    toDate: (date) => scale(plan.days.filter((d) => d.date <= date).reduce((a, d) => { for (const [k] of PLAN_KEYS) a[k] += d[k] || 0; return a; }, ZERO())),
    month: plan ? scale(plan.days.reduce((a, d) => { for (const [k] of PLAN_KEYS) a[k] += d[k] || 0; return a; }, ZERO())) : null,
  };
}

function morning(db, { businessId, rm, today, baseUrl, nowMs }) {
  const t = db.prepare('SELECT * FROM rm_day_target WHERE business_id = ? AND plan_date = ? AND rm_name = ?').get(businessId, today, rm);
  if (!t) return null;
  const link = `${baseUrl}${mailReply.BASE_PATH}?t=${encodeURIComponent(mailReply.sign({ b: businessId, a: 'rm', w: rm, k: 'rm_morning', d: today }, nowMs))}`;
  if (!t.is_working_day) {
    return { subject: `${dayName(today)}: a non-working day${t.day_note ? ` (${t.day_note})` : ''}`, html: WRAP(`<p>Hello ${esc(first(rm))},</p><p>Today is a non-working day${t.day_note ? `: ${esc(t.day_note)}` : ''}, so there are no calls on your plan. Your next target is ${fmt(t.daily_target_txns)} transactions.</p><p>Regards,<br><b>TARA</b></p>`), text: 'Non-working day: no calls today.' };
  }
  const P = rmPlanShare(db, businessId, rm, today);
  const calls = db.prepare('SELECT rank, external_ref, csp_name, phone, priority, daily_target_txns FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? ORDER BY rank').all(businessId, today, rm);
  const urgent = calls.filter((c) => c.priority === 'urgent').length;
  // every call, in numbers only: the planner's transaction target for the CSP today, what it did yesterday, when it last transacted,
  // and how many of each scheme it still needs this month (its own goals, the same numbers the product agents ask for)
  const yByCode = P.reportDay ? new Map(safe(() => db.prepare('SELECT code, txn_count FROM src_daily WHERE business_id = ? AND date = ?').all(businessId, P.reportDay), []).map((r) => [r.code, r.txn_count])) : new Map();
  const lastTxn = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ? AND code = ? AND txn_count > 0');
  const gapRows = safe(() => db.prepare(`SELECT me.external_ref AS ref, pa.external_ref AS k, MAX(0, ROUND(g.target_value - g.progress_value)) AS left_
      FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
     WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND me.rm_name = ? AND pa.external_ref IN ('pmjdy', 'apy', 'pmjjby', 'pmsby')`).all(businessId, rm), []);
  const gaps = new Map();
  for (const g of gapRows) { if (!gaps.has(g.ref)) gaps.set(g.ref, {}); gaps.get(g.ref)[g.k] = (gaps.get(g.ref)[g.k] || 0) + g.left_; }
  const N = (v, b) => `<td style="${T}text-align:right">${v === null || v === undefined ? '-' : b ? `<b>${fmt(v)}</b>` : fmt(v)}</td>`;
  const shortDate = (d) => (d ? `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}` : 'never');
  const rows = calls.map((c) => {
    const phone = String(c.phone || '').replace(/^\+91/, '');
    const g = gaps.get(c.external_ref) || {};
    const last = safe(() => lastTxn.get(businessId, c.external_ref).d, null);
    return `<tr><td style="${T}text-align:right">${c.rank}</td><td style="${T}"><b>${esc(c.csp_name)}</b></td><td style="${T}white-space:nowrap">${esc(phone)}</td><td style="${T}white-space:nowrap">${shortDate(last)}</td>${N(yByCode.get(c.external_ref) ?? 0)}${N(c.daily_target_txns, true)}${['pmjdy', 'apy', 'pmjjby', 'pmsby'].map((k) => N(g[k] ?? null)).join('')}<td style="${T}min-width:110px">&nbsp;</td></tr>`;
  }).join('');
  const TH = `${T}background:#eef1f6;`;
  const th = (x, r) => `<th style="${TH}text-align:${r ? 'right' : 'left'}">${x}</th>`;
  const td = (x, r, b) => `<td style="${T}text-align:${r ? 'right' : 'left'}">${b ? `<b>${x}</b>` : x}</td>`;
  const parts = [];

  // 1. the last day with the bank's figures: your share of the plan against what your CSPs did (the same table as the kiosk team's daily report)
  const rd = P.reportDay;
  const yAct = rd ? rmSums(db, businessId, rm, rd, rd) : null;
  const yPlan = rd ? P.day(rd) : null;
  const ySt = rd ? db.prepare('SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? GROUP BY status').all(businessId, rd, rm) : [];
  const yN = Object.fromEntries(ySt.map((r) => [r.status, r.n]));
  const yCalls = ySt.reduce((a, r) => a + r.n, 0);
  let secA = `<h3 style="margin:16px 0 6px">1. ${rd ? dayName(rd) : 'Yesterday'}: what was planned, and what your CSPs did</h3>`;
  if (!yAct) secA += '<p style="font-size:13px">The bank\'s figures have not arrived yet, so there is nothing to compare.</p>';
  else {
    let rows = '';
    for (const [k, name] of PLAN_KEYS) {
      const pl = yPlan ? yPlan[k] : null;
      rows += `<tr>${td(name)}${td(pl === null ? 'no plan' : fmt(pl), true)}${td(fmt(yAct[k]), true, true)}${td(pl === null ? '' : (yAct[k] - pl >= 0 ? '+' : '') + fmt(yAct[k] - pl), true)}${td(verdict(yAct[k], pl), true)}</tr>`;
    }
    if (yCalls) rows += `<tr>${td('Your calls marked')}${td(fmt(yCalls), true)}${td(fmt(yCalls - (yN.open || 0)), true, true)}${td(`${fmt(yN.done || 0)} spoken, ${fmt(yN.promised || 0)} promised, ${fmt(yN.unreachable || 0)} not reachable`, false)}${td(verdict(yCalls - (yN.open || 0), yCalls), true)}</tr>`;
    secA += `<table style="border-collapse:collapse"><tr>${th('')}${th('Plan', 1)}${th('Actual', 1)}${th('Difference', 1)}${th('Of plan', 1)}</tr>${rows}</table>`;
  }
  parts.push(secA);

  // 2. the month so far
  if (rd && rd.slice(0, 7) === today.slice(0, 7) && P.plan) {
    const mAct = rmSums(db, businessId, rm, `${today.slice(0, 7)}-01`, rd);
    const mPlan = P.toDate(rd);
    let rows = '';
    for (const [k, name] of PLAN_KEYS) rows += `<tr>${td(name)}${td(fmt(mPlan[k]), true)}${td(fmt(mAct[k]), true, true)}${td((mAct[k] - mPlan[k] >= 0 ? '+' : '') + fmt(mAct[k] - mPlan[k]), true)}${td(verdict(mAct[k], mPlan[k]), true)}</tr>`;
    parts.push(`<h3 style="margin:16px 0 6px">2. The month so far (1 to ${dayName(rd)})</h3><table style="border-collapse:collapse"><tr>${th('')}${th('Plan to date', 1)}${th('Actual', 1)}${th('Difference', 1)}${th('Of plan', 1)}</tr>${rows}</table>`);
  }

  // 3. today
  const tp = P.day(today);
  const todayTxns = tp ? tp.txns : t.daily_target_txns;
  parts.push(`<h3 style="margin:16px 0 6px">${parts.length + 1}. Today, ${dayName(today)}: your target</h3>
<table style="border-collapse:collapse"><tr>${th('')}${th('Target', 1)}${th('Month plan', 1)}</tr>${PLAN_KEYS.map(([k, name]) => `<tr>${td(name)}${td(tp ? fmt(tp[k]) : k === 'txns' ? fmt(todayTxns) : 'no plan', true, true)}${td(P.month ? fmt(P.month[k]) : '', true)}</tr>`).join('')}<tr>${td('Calls to make')}${td(fmt(calls.length), true, true)}${td(urgent ? `${urgent} urgent` : '', true)}</tr></table>`);

  // 4. who to call
  parts.push(`<h3 style="margin:16px 0 6px">${parts.length + 1}. Who to call today (${calls.length})</h3>
<table style="border-collapse:collapse"><tr>${th('#', 1)}${th('CSP')}${th('Phone')}${th('Last txn')}${th(`Txns ${P.reportDay ? shortDate(P.reportDay) : 'yesterday'}`, 1)}${th('Target today: txns', 1)}${th('PMJDY left', 1)}${th('APY left', 1)}${th('PMJJBY left', 1)}${th('PMSBY left', 1)}${th('Remarks')}</tr>${rows}</table>`);

  const html = WRAP(`<p>Hello ${esc(first(rm))},</p>
<p>This is TARA with your plan for ${dayName(today)}. It is your share of the team's plan, set against what your CSPs did.</p>
${parts.join('\n')}
${button(link, 'Record my calls and remarks')}
<p>Regards,<br><b>TARA</b></p>`);
  const yPct = yAct && yPlan && yPlan.txns > 0 ? Math.round((yAct.txns / yPlan.txns) * 100) : null;
  return { subject: `Your plan for ${dayName(today)}: ${calls.length} calls, ${fmt(todayTxns)} transactions${yPct !== null ? ` | ${dayName(rd)} was ${yPct}% of plan` : ''}`, html, text: `Your plan for ${dayName(today)}: ${calls.length} calls, target ${fmt(todayTxns)} transactions.` };
}

// What the RM's own CSPs actually did on a date (the bank's daily report).
function rmActual(db, businessId, rm, date) {
  return safe(() => db.prepare(`SELECT COUNT(*) AS rows_, COALESCE(SUM(d.txn_count), 0) AS txns FROM src_daily d JOIN micro_entrepreneur me ON me.external_ref = d.code AND me.business_id = d.business_id
      WHERE d.business_id = ? AND d.date = ? AND me.rm_name = ?`).get(businessId, date, rm), { rows_: 0, txns: 0 });
}

function noon(db, { businessId, rm, today, baseUrl, nowMs }) {
  // yesterday, or the last day before today the RM had a working plan
  let day = null;
  for (let i = 1; i <= 7 && !day; i += 1) {
    const d = addDays(today, -i);
    const t = db.prepare('SELECT is_working_day FROM rm_day_target WHERE business_id = ? AND plan_date = ? AND rm_name = ?').get(businessId, d, rm);
    if (t && t.is_working_day) day = d;
  }
  if (!day) return null;
  const t0 = db.prepare('SELECT * FROM rm_day_target WHERE business_id = ? AND plan_date = ? AND rm_name = ?').get(businessId, day, rm);
  // the target is the RM's share of the team plan (same as the morning mail and the kiosk team's report); the planner's own figure only if there is no plan
  const pDay = rmPlanShare(db, businessId, rm, today).day(day);
  const t = pDay ? { ...t0, daily_target_txns: pDay.txns } : t0;
  const link = `${baseUrl}${mailReply.BASE_PATH}?t=${encodeURIComponent(mailReply.sign({ b: businessId, a: 'rm', w: rm, k: 'rm_noon', d: day }, nowMs))}`;
  const st = db.prepare("SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? GROUP BY status").all(businessId, day, rm);
  const n = Object.fromEntries(st.map((r) => [r.status, r.n]));
  const planned = st.reduce((s, r) => s + r.n, 0);
  const open = n.open || 0;
  const marked = planned - open;
  const act = rmActual(db, businessId, rm, day);
  const have = act.rows_ > 0;
  const pct = have && t.daily_target_txns > 0 ? Math.round((act.txns / t.daily_target_txns) * 100) : null;
  const unmarked = db.prepare("SELECT csp_name, priority, reasons FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? AND status = 'open' ORDER BY rank LIMIT 12").all(businessId, day, rm);
  const gaps = [];
  if (open > 0) gaps.push(`${open} of your ${planned} calls were not marked, so I cannot tell if they were made`);
  if (pct !== null && pct < 100) gaps.push(`your CSPs did ${fmt(act.txns)} transactions against a target of ${fmt(t.daily_target_txns)} (${pct}%)`);
  const rows = unmarked.map((c) => `<tr><td style="${T}"><b>${esc(c.csp_name)}</b></td><td style="${T}">${esc(c.priority)}</td><td style="${T}">${esc(safe(() => JSON.parse(c.reasons), [])[0] || '')}</td></tr>`).join('');
  const html = WRAP(`<p>Hello ${esc(first(rm))},</p>
<p>This is TARA. Here is what happened on your plan for <b>${dayName(day)}</b>.</p>
<h3 style="margin:14px 0 6px">1. Your calls</h3>
<ul><li>Planned: <b>${planned}</b>. Marked: <b>${marked}</b> (${fmt(n.done || 0)} spoken, ${fmt(n.promised || 0)} promised, ${fmt(n.unreachable || 0)} not reachable). <b style="color:${open ? '#b91c1c' : '#15803d'}">Not marked: ${open}</b>.</li></ul>
<h3 style="margin:14px 0 6px">2. Your CSPs' transactions</h3>
${have ? `<ul><li>Target <b>${fmt(t.daily_target_txns)}</b>, actual <b>${fmt(act.txns)}</b>${pct !== null ? ` (<b style="color:${pct >= 100 ? '#15803d' : pct >= 90 ? '#b45309' : '#b91c1c'}">${pct}%</b>)` : ''}.</li></ul>` : '<p style="font-size:13px">The bank\'s figures for that day have not reached me yet, so there is nothing to compare.</p>'}
${open ? `<h3 style="margin:14px 0 6px">3. Calls I could not see being done</h3><table style="border-collapse:collapse"><tr><th style="${T}background:#eef1f6;text-align:left">CSP</th><th style="${T}background:#eef1f6;text-align:left">Priority</th><th style="${T}background:#eef1f6;text-align:left">Why it was on your list</th></tr>${rows}</table>${open > unmarked.length ? `<p style="font-size:12px;color:#6b7280">and ${open - unmarked.length} more.</p>` : ''}` : ''}
<h3 style="margin:14px 0 6px">${open ? '4' : '3'}. Please tell me why</h3>
<p style="font-size:13px">${gaps.length ? `Where the day fell short (${gaps.join('; ')}), I need the reason, so that the plan and the leaders' report are accurate. For each call not marked, was it not made, not reachable, or made but not recorded? If the transactions were short, what was happening in your area?` : 'Everything on the plan was done and recorded. If anything got in your way, tell me below.'}</p>
${button(link, 'Reply to TARA with the reasons')}
<p>Your answers appear in the leadership team's daily report.</p><p>Regards,<br><b>TARA</b></p>`);
  return { day, subject: `What happened on your plan, ${dayName(day)}: ${marked} of ${planned} calls marked${pct !== null ? `, transactions ${pct}% of target` : ''}`, html, text: `Yesterday: ${marked} of ${planned} calls marked. Please open this mail in HTML and reply with the reasons.` };
}


// ---- the product owner's mails: passbook printer and MATM (micro ATM). TARA holds daily passbook and MATM counts per CSP (the bank's daily report) and the bank's monthly MATM
// target; the bank sets no passbook target, so for passbook the mail uses the recent average of the CSPs and says so. ----
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (date) => `${MON[Number(date.slice(5, 7)) - 1]}-${date.slice(2, 4)}`;
const monthNo = (label) => MON.indexOf(String(label).slice(0, 3));

function pbMatmFacts(db, businessId, date) {
  const month = date.slice(0, 7);
  const first = `${month}-01`;
  const holidays = new Map(safe(() => db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ?').all(businessId), []).map((r) => [r.date, r.name]));
  const days = calendar.workingDaysOfMonth(date, holidays);
  const left = days.filter((d) => d >= date).length;
  const row = safe(() => db.prepare('SELECT SUM(matm) AS t FROM src_month_target WHERE business_id = ? AND month = ?').get(businessId, monthLabel(date)), null);
  let target = row && row.t > 0 ? row.t : null;
  let targetNote = '';
  if (!target) {
    const all = safe(() => db.prepare('SELECT month, SUM(matm) AS t FROM src_month_target WHERE business_id = ? GROUP BY month').all(businessId), []).filter((r) => r.t > 0);
    all.sort((a, b) => (Number(String(b.month).slice(4)) - Number(String(a.month).slice(4))) || (monthNo(b.month) - monthNo(a.month)));
    if (all.length) { target = all[0].t; targetNote = `The bank has not posted a ${monthLabel(date)} MATM target yet, so this uses ${all[0].month}'s (${fmt(all[0].t)}).`; }
  }
  return { first, left, totalDays: days.length, target, targetNote };
}

function dayTotals(db, businessId, date) {
  return safe(() => db.prepare('SELECT COUNT(*) AS rows_, COALESCE(SUM(passbook), 0) AS pb, COALESCE(SUM(matm), 0) AS mt, COALESCE(SUM(CASE WHEN passbook > 0 THEN 1 ELSE 0 END), 0) AS pbc, COALESCE(SUM(CASE WHEN matm > 0 THEN 1 ELSE 0 END), 0) AS mtc FROM src_daily WHERE business_id = ? AND date = ?').get(businessId, date), { rows_: 0, pb: 0, mt: 0, pbc: 0, mtc: 0 });
}

// CSPs that did a lot of passbook or MATM in the 14 days before and nothing in the last 3 days: the easiest ones to bring back.
function droppedCsps(db, businessId, col, date) {
  return safe(() => db.prepare(`SELECT d.code, COALESCE(c.name, d.code) AS name, COALESCE(c.district, '') AS district,
        SUM(CASE WHEN d.date <= ? THEN d.${col} ELSE 0 END) AS before_, SUM(CASE WHEN d.date > ? THEN d.${col} ELSE 0 END) AS recent
      FROM src_daily d LEFT JOIN src_csp c ON c.business_id = d.business_id AND c.code = d.code
     WHERE d.business_id = ? AND d.date > ? AND d.date <= ? GROUP BY d.code HAVING before_ >= 10 AND recent = 0 ORDER BY before_ DESC LIMIT 8`)
    .all(addDays(date, -3), addDays(date, -3), businessId, addDays(date, -17), date), []);
}

function ownerMail(db, { businessId, owner, today, kind, baseUrl, nowMs }) {
  const reportDay = kind === 'noon' ? addDays(today, -1) : today;
  const last = addDays(today, -1);                      // the newest day the bank's figures can cover
  const f = pbMatmFacts(db, businessId, today);
  const link = `${baseUrl}${mailReply.BASE_PATH}?t=${encodeURIComponent(mailReply.sign({ b: businessId, a: 'owner', w: owner.name, k: `owner_${kind}`, d: reportDay }, nowMs))}`;
  const mtd = safe(() => db.prepare('SELECT COALESCE(SUM(matm), 0) AS mt FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ?').get(businessId, f.first, last), { mt: 0 });
  const hist = [0, 1, 2, 3, 4, 5, 6].map((i) => dayTotals(db, businessId, addDays(last, -i))).filter((x) => x.rows_ > 0);
  const avgPb = hist.length ? hist.reduce((s, x) => s + x.pb, 0) / hist.length : 0;
  const avgMt = hist.length ? hist.reduce((s, x) => s + x.mt, 0) / hist.length : 0;
  const remaining = f.target !== null ? Math.max(0, f.target - mtd.mt) : null;
  const needDay = remaining !== null && f.left > 0 ? remaining / f.left : null;
  const dropPb = droppedCsps(db, businessId, 'passbook', last);
  const dropMt = droppedCsps(db, businessId, 'matm', last);
  const TH = `${T}background:#eef1f6;`;
  const list = (rows, col, n) => (rows.length
    ? `<table style="border-collapse:collapse"><tr><th style="${TH}text-align:left">CSP</th><th style="${TH}text-align:left">District</th><th style="${TH}text-align:right">${col} in the 14 days before</th></tr>${rows.slice(0, n).map((r) => `<tr><td style="${T}"><b>${esc(r.name)}</b></td><td style="${T}">${esc(r.district)}</td><td style="${T}text-align:right">${fmt(r.before_)}</td></tr>`).join('')}</table>`
    : '<p style="font-size:13px">None: no CSP that was active has gone quiet.</p>');
  if (kind === 'morning') {
    const html = WRAP(`<p>Hello ${esc(first(owner.name))},</p>
<p>This is TARA with your passbook printer and MATM plan for <b>${dayName(today)}</b>.</p>
<h3 style="margin:14px 0 6px">1. MATM (micro ATM)</h3>
<ul><li>${f.target !== null ? `The bank's monthly target is <b>${fmt(f.target)}</b>. Done so far this month: <b>${fmt(mtd.mt)}</b>. Still to do: <b>${fmt(remaining)}</b> over ${f.left} working days, which is about <b>${fmt(needDay)} a day</b>.` : 'There is no MATM target on file.'}</li>
<li>The last ${hist.length} day${hist.length === 1 ? "" : "s"} averaged <b>${fmt(avgMt)}</b> a day.${needDay !== null ? ` ${needDay > avgMt * 1.1 ? 'That is below what is needed, so the pace must rise.' : 'That is on or above what is needed.'}` : ''}</li></ul>
${f.targetNote ? `<p style="font-size:12px;color:#6b7280">${esc(f.targetNote)}</p>` : ''}
<h3 style="margin:14px 0 6px">2. Passbook printer</h3>
<ul><li>The bank has set no passbook target, so the aim is to hold the recent pace: the last ${hist.length} day${hist.length === 1 ? "" : "s"} averaged <b>${fmt(avgPb)}</b> a day. Today's aim: <b>${fmt(Math.ceil(avgPb))}</b> or more.</li></ul>
<h3 style="margin:14px 0 6px">3. Who to call first</h3>
<p style="font-size:13px"><b>MATM:</b> CSPs that were active and have been quiet for the last 3 days.</p>${list(dropMt, 'MATM', 8)}
<p style="font-size:13px"><b>Passbook printer:</b> the same for passbook.</p>${list(dropPb, 'Passbook', 8)}
<h3 style="margin:14px 0 6px">4. What I need from you</h3><ul><li>Call the CSPs above and find out why they stopped: a device or paper problem, no customers, or something else.</li><li>Tell me anything blocking you, using the button below.</li></ul>
${button(link, 'Reply to TARA')}<p>At noon tomorrow I will send you what happened against this plan.</p><p>Regards,<br><b>TARA</b></p>`);
    return { subject: `Your passbook printer and MATM plan for ${dayName(today)}${needDay !== null ? `: about ${fmt(needDay)} MATM a day needed` : ''}`, html, text: 'Your passbook printer and MATM plan for today.' };
  }
  // noon: yesterday
  const y = dayTotals(db, businessId, reportDay);
  const have = y.rows_ > 0;
  const mtdY = safe(() => db.prepare('SELECT COALESCE(SUM(matm), 0) AS mt FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ?').get(businessId, f.first, reportDay), { mt: 0 }).mt;
  const aimMt = f.target ? f.target / f.totalDays : null;
  const pctMt = have && aimMt ? Math.round((y.mt / aimMt) * 100) : null;
  const pctPb = have && avgPb > 0 ? Math.round((y.pb / avgPb) * 100) : null;
  const col = (p) => (p >= 100 ? '#15803d' : p >= 90 ? '#b45309' : '#b91c1c');
  const short = have && ((pctMt !== null && pctMt < 100) || (pctPb !== null && pctPb < 100));
  const html = WRAP(`<p>Hello ${esc(first(owner.name))},</p>
<p>This is TARA. Here is what happened on passbook printer and MATM on <b>${dayName(reportDay)}</b>.</p>
${have ? `<table style="border-collapse:collapse"><tr><th style="${TH}text-align:left"></th><th style="${TH}text-align:right">Aim</th><th style="${TH}text-align:right">Actual</th><th style="${TH}text-align:right">Of aim</th><th style="${TH}text-align:right">CSPs active</th></tr>
<tr><td style="${T}">MATM</td><td style="${T}text-align:right">${aimMt ? fmt(aimMt) : 'no target'}</td><td style="${T}text-align:right"><b>${fmt(y.mt)}</b></td><td style="${T}text-align:right">${pctMt !== null ? `<b style="color:${col(pctMt)}">${pctMt}%</b>` : ''}</td><td style="${T}text-align:right">${fmt(y.mtc)}</td></tr>
<tr><td style="${T}">Passbook printer</td><td style="${T}text-align:right">${fmt(avgPb)} (recent average)</td><td style="${T}text-align:right"><b>${fmt(y.pb)}</b></td><td style="${T}text-align:right">${pctPb !== null ? `<b style="color:${col(pctPb)}">${pctPb}%</b>` : ''}</td><td style="${T}text-align:right">${fmt(y.pbc)}</td></tr></table>
<p style="font-size:13px">${f.target ? `MATM this month so far: <b>${fmt(mtdY)}</b> of ${fmt(f.target)}. ` : ''}The MATM aim is the month's target spread evenly over ${f.totalDays} working days.${f.targetNote ? ` ${esc(f.targetNote)}` : ''}</p>` : '<p style="font-size:13px">The bank\'s figures for that day have not reached me yet, so there is nothing to compare.</p>'}
<h3 style="margin:14px 0 6px">Please tell me why</h3>
<p style="font-size:13px">${short ? 'Where the day fell short, please say what was happening: which CSPs stopped, and was it a device, paper, network or demand problem? Your answer appears in the leadership team\'s daily report.' : 'Nothing fell short. If anything got in your way, tell me below.'}</p>
<p style="font-size:13px"><b>CSPs gone quiet on MATM</b></p>${list(dropMt, 'MATM', 5)}<p style="font-size:13px"><b>CSPs gone quiet on passbook printer</b></p>${list(dropPb, 'Passbook', 5)}
${button(link, 'Reply to TARA with the reasons')}<p>Regards,<br><b>TARA</b></p>`);
  return { subject: `Passbook printer and MATM, ${dayName(reportDay)}${have ? `: MATM ${fmt(y.mt)}, passbook ${fmt(y.pb)}` : ': figures not in yet'}`, html, text: 'Yesterday on passbook printer and MATM. Please open this mail in HTML and reply with the reasons.' };
}

// -> { day, kind, mails: [{ rm, email, subject, html, text }], skipped: [{ rm, why }] }
function build(db, businessId, nowMs = Date.now(), { kind = 'morning', baseUrl = 'https://indev.eko.in/orchestrator', owners = [] } = {}) {
  const today = istDate(nowMs);
  const contacts = rmContacts(db, businessId);
  const out = { day: today, kind, mails: [], skipped: [] };
  const names = rmNames(db, businessId, today);
  if (!names.length) out.skipped.push({ rm: null, why: 'no RM plan has been built for today yet' });
  for (const rm of names) {
    const email = contacts.get(String(rm).trim().toLowerCase());
    if (!email) { out.skipped.push({ rm, why: 'no email address on file' }); continue; }
    const m = (kind === 'noon' ? noon : morning)(db, { businessId, rm, today, baseUrl, nowMs });
    if (!m) { out.skipped.push({ rm, why: kind === 'noon' ? 'no earlier working day to report on' : 'no plan' }); continue; }
    out.mails.push({ rm, email, subject: m.subject, html: m.html, text: m.text });
  }
  for (const o of owners) {
    const m = ownerMail(db, { businessId, owner: o, today, kind, baseUrl, nowMs });
    out.mails.push({ rm: o.name, email: o.email, subject: m.subject, html: m.html, text: m.text });
  }
  return out;
}

module.exports = { build };
