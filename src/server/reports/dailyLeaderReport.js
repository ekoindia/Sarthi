'use strict';

// The daily report to the leadership team: how the day we planned actually went, where the month stands against the plan, and what today asks.
// It compares like with like. The bank's figures for a day reach TARA the next morning, so the report is about the LAST DAY WITH FIGURES (normally yesterday), set against what the plan said for that day.
// Everything is counted from TARA's own tables; when a number has not arrived yet the report says so instead of showing a zero.
// Read-only: it builds the mail, it does not send it (the rack email sender does, see senders/daily_leader_report.py).

const fs = require('node:fs');
const path = require('node:path');
const sends = require('../sends');
const briefing = require('../today/briefing');
const businessSettings = require('../businessSettings/store');
const mailReply = require('../mailReply');

const PLAN_DIR = path.join(__dirname, 'plans');
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const fmt = (n) => Math.round(n).toLocaleString('en-IN');
const lakh = (inr) => `₹${(inr / 1e5).toFixed(1)} L`;
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (d) => { const t = new Date(`${d}T00:00:00Z`); return `${DOW[t.getUTCDay()]} ${t.getUTCDate()} ${t.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`; };
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };

function loadPlan(month) {
  try { return JSON.parse(fs.readFileSync(path.join(PLAN_DIR, `${month}.json`), 'utf8')); } catch { return null; }
}

const KEYS = [['txns', 'Transactions'], ['pmjdy', 'PMJDY (new accounts)'], ['apy', 'APY (pension)'], ['pmjjby', 'PMJJBY (life insurance)'], ['pmsby', 'PMSBY (accident insurance)']];

// What happened on one date, from the bank's daily report (src_daily): totals per product and how many CSPs transacted.
function actualFor(db, businessId, date) {
  const r = db.prepare('SELECT COUNT(*) AS rows_, SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(CASE WHEN txn_count > 0 THEN 1 ELSE 0 END) AS active FROM src_daily WHERE business_id = ? AND date = ?').get(businessId, date);
  return r && r.rows_ > 0 ? { txns: r.txns || 0, pmjdy: r.pmjdy || 0, apy: r.apy || 0, pmjjby: r.pmjjby || 0, pmsby: r.pmsby || 0, active: r.active || 0 } : null;
}

function monthToDate(db, businessId, from, to) {
  const r = db.prepare('SELECT SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ?').get(businessId, from, to);
  return { txns: r.txns || 0, pmjdy: r.pmjdy || 0, apy: r.apy || 0, pmjjby: r.pmjjby || 0, pmsby: r.pmsby || 0 };
}

function earnedAsOf(db, businessId, date) {
  const r = db.prepare("SELECT accrued_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' AND as_of = ?").get(businessId, date);
  return r ? r.accrued_inr : null;
}

const T = 'font-size:13px;border:1px solid #d7dce3;padding:5px 8px;';
const th = (x, r) => `<th style="${T}background:#eef1f6;text-align:${r ? 'right' : 'left'}">${x}</th>`;
const td = (x, r, b) => `<td style="${T}text-align:${r ? 'right' : 'left'}">${b ? `<b>${x}</b>` : x}</td>`;
const verdict = (actual, plan) => {
  if (!plan) return '';
  const pct = Math.round((actual / plan) * 100);
  const col = pct >= 100 ? '#15803d' : pct >= 90 ? '#b45309' : '#b91c1c';
  return `<span style="color:${col};font-weight:bold">${pct}%</span>`;
};


// ---- the report agent: it studies how things are moving, decides what matters most today, and chooses what the mail leads with. ----
// It reads the last 7 days against the plan, finds the biggest gap, the best improvement and the trend, and picks a different angle by day:
// a Monday reviews the whole past week, a Friday closes the week, the 14th and 21st test whether the goal is still possible, and an ordinary day spotlights the biggest gap.
// Every sentence is built from the numbers; there is no AI writer in it. The reasons are shown, so a leader can see why it chose what it chose.
const WHY = {
  txns: 'Transactions are the biggest part of commission, so every missed transaction costs money the same day.',
  pmjdy: 'New accounts feed everything else, and account opening has been falling.',
  apy: 'APY carries the most SBI scorecard marks (11) of the four schemes.',
  pmjjby: 'PMJJBY is worth 9 SBI scorecard marks and is the easiest to sell to existing customers.',
  pmsby: 'PMSBY is worth 9 SBI scorecard marks and is sold together with PMJJBY.',
};

function pctOf(actual, plan) { return plan > 0 ? Math.round((actual / plan) * 100) : null; }

function dayPct(db, businessId, plan, date) {
  const a = safe(() => actualFor(db, businessId, date), null);
  const p = plan ? plan.days.find((x) => x.date === date) : null;
  if (!a || !p || p.kind === 'Off') return null;
  const out = { date };
  for (const [k] of KEYS) out[k] = pctOf(a[k], p[k]);
  return out;
}

function analyse(db, businessId, plan, reportDay, today, eNow, goal, fc) {
  if (!plan) return null;
  const hist = [];
  for (let i = 0; i < 12 && hist.length < 8; i += 1) { const x = dayPct(db, businessId, plan, addDays(reportDay, -i)); if (x) hist.push(x); } // working days with figures only: a Sunday is skipped
  if (!hist.length) return null;
  const last = hist[0];
  const prev = hist[1] || null;
  const lines = [];
  const why = [];

  // the biggest gap on the day
  const gaps = KEYS.filter(([k]) => last[k] !== null).map(([k, n]) => ({ k, n, pct: last[k] })).sort((a, b) => a.pct - b.pct);
  const worst = gaps[0];
  const best = gaps[gaps.length - 1];
  if (worst.pct >= 100) lines.push(`Every measure met its plan on ${dayName(last.date)}. The weakest was ${worst.n} at ${worst.pct}%.`);
  else lines.push(`The biggest gap on ${dayName(last.date)} was <b>${worst.n} at ${worst.pct}% of plan</b>. ${WHY[worst.k]}`);
  why.push(`It picked ${worst.n} because it is the furthest below plan of the five measures (${gaps.map((g) => `${g.n} ${g.pct}%`).join(', ')}).`);

  // improvement against the day before
  if (prev) {
    const moves = KEYS.filter(([k]) => last[k] !== null && prev[k] !== null).map(([k, n]) => ({ n, d: last[k] - prev[k] })).sort((a, b) => b.d - a.d);
    const up = moves[0];
    const down = moves[moves.length - 1];
    if (up.d > 0) lines.push(`Best improvement on the day before: <b>${up.n}, up ${up.d} points</b> against plan.`);
    if (down.d < 0) lines.push(`Slipped most on the day before: <b>${down.n}, down ${Math.abs(down.d)} points</b>.`);
    if (up.d <= 0 && down.d >= 0) lines.push('No change against the day before.');
    why.push(`Improvement compares each measure's share of plan with ${dayName(prev.date)}.`);
  }

  // the trend over the days we have
  if (hist.length >= 3) {
    const avg = (h) => Math.round(KEYS.reduce((s, [k]) => s + (h[k] || 0), 0) / KEYS.length);
    const series = hist.slice(0, 4).reverse().map(avg);
    const rising = series.every((v, i) => i === 0 || v >= series[i - 1]);
    const falling = series.every((v, i) => i === 0 || v <= series[i - 1]);
    lines.push(`Overall share of plan over the last ${series.length} days: ${series.join('% → ')}%${rising ? ' (improving every day)' : falling ? ' (falling every day)' : ''}.`);
    why.push('The trend is the average share of plan across the five measures, day by day.');
  }

  // the angle that changes with the day
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const dom = Number(today.slice(8));
  const wd = plan.days.filter((d) => d.kind !== 'Off');
  if (dom === 14 || dom === 21) {
    const left = wd.filter((d) => d.date >= today).length;
    if (eNow !== null && left > 0) {
      const need = (goal - eNow) / left;
      const planned = (plan.days[plan.days.length - 1].earned_cum_lakh * 1e5 - eNow) / left;
      lines.push(`<b>Checkpoint:</b> to reach ${lakh(goal)} the remaining ${left} working days must add about ${lakh(need)} a day. ${need > planned * 1.15 ? 'That is well above what the plan expected, so ₹1 crore is at risk.' : 'That is close to what the plan expected, so ₹1 crore is still possible.'}`);
      why.push(`Day ${dom} is a planned checkpoint, so it tests whether the goal is still reachable at the pace needed.`);
    }
  } else if (dow === 1) {
    const wk = []; for (let i = 0; i < 7; i += 1) { const x = dayPct(db, businessId, plan, addDays(today, -7 + i)); if (x) wk.push(x); }
    if (wk.length) { const t = Math.round(wk.reduce((s, x) => s + (x.txns || 0), 0) / wk.length); lines.push(`<b>Last week:</b> transactions averaged ${t}% of plan across ${wk.length} working days.`); why.push('Monday looks back over the whole past week.'); }
  } else if (dow === 5) {
    lines.push(`<b>Week close:</b> ${hist.slice(0, 5).filter((h) => h.txns >= 100).length} of the last ${Math.min(hist.length, 5)} working days met the transaction plan.`);
    why.push('Friday closes the week by counting the days that met plan.');
  } else if (worst.pct < 100) {
    const pt = plan.days.find((d) => d.date === today);
    if (pt && pt.kind !== 'Off') lines.push(`<b>Focus today:</b> ${worst.n}. Today's target is ${fmt(pt[worst.k])}${pt.calls ? ` and the RMs make ${pt.calls.top + pt.calls.balance + pt.calls.winback + pt.calls.slab + pt.calls.revive + pt.calls.loans} calls` : ''}.`);
  }
  return { html: `<div style="background:#f6f8fb;border-left:4px solid #3b82f6;padding:8px 14px;margin:12px 0"><b>What stands out today</b><ul style="font-size:13px;margin:6px 0">${lines.map((l) => `<li>${l}</li>`).join('')}</ul><details style="font-size:12px;color:#6b7280"><summary>Why TARA chose this</summary>${why.map((w) => `<div>${w}</div>`).join('')}</details></div>`, worst: worst.k };
}

function build(db, businessId, nowMs = Date.now(), { baseUrl = process.env.REPLY_BASE_URL || 'https://indev.eko.in/orchestrator' } = {}) {
  const business = db.prepare('SELECT name FROM business WHERE id = ?').get(businessId);
  if (!business) return null;
  const today = istDate(nowMs);
  const month = today.slice(0, 7);
  const plan = loadPlan(month);
  const planDay = (d) => (plan ? plan.days.find((x) => x.date === d) : null);
  const goal = businessSettings.monthlyGoal(db, businessId);

  // the last day the bank's figures have reached us for (normally yesterday)
  const latest = safe(() => db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d, null);
  const wanted = addDays(today, -1);
  const reportDay = latest && latest < wanted ? latest : wanted;
  const act = safe(() => actualFor(db, businessId, reportDay), null);
  const pd = planDay(reportDay);
  const behindNote = latest && latest < wanted ? `The bank's figures for ${dayName(wanted)} have not reached us yet, so this report is about ${dayName(reportDay)}, the latest day we have.` : '';

  const parts = [];

  // ---- A. the day we planned against what happened
  let secA = `<h3 style="margin:16px 0 6px">1. ${dayName(reportDay)}: what we planned, and what happened</h3>`;
  if (behindNote) secA += `<p style="color:#b45309;font-size:13px">${behindNote}</p>`;
  if (!act) {
    secA += '<p>The bank\'s figures for this day have not arrived yet, so there is nothing to compare. I will report it as soon as they do.</p>';
  } else {
    let rows = '';
    for (const [k, name] of KEYS) {
      const p = pd ? pd[k] : null;
      rows += `<tr>${td(name)}${td(p === null ? 'no plan' : fmt(p), true)}${td(fmt(act[k]), true, true)}${td(p === null ? '' : (act[k] - p >= 0 ? '+' : '') + fmt(act[k] - p), true)}${td(verdict(act[k], p), true)}</tr>`;
    }
    const e1 = earnedAsOf(db, businessId, reportDay);
    // on the first day of a month the running count starts again from zero, so the day's addition is the whole of it
    const e0raw = earnedAsOf(db, businessId, addDays(reportDay, -1));
    const e0 = e0raw !== null && e1 !== null && e1 < e0raw ? 0 : e0raw;
    const pe0 = planDay(addDays(reportDay, -1));
    const planAdd = pd ? (pd.earned_cum_lakh - (pe0 ? pe0.earned_cum_lakh : 0)) * 1e5 : null;
    if (e1 !== null && e0 !== null && e1 >= e0) rows += `<tr>${td('Commission added that day')}${td(planAdd === null ? 'no plan' : lakh(planAdd), true)}${td(lakh(e1 - e0), true, true)}${td(planAdd === null ? '' : (e1 - e0 - planAdd >= 0 ? '+' : '-') + lakh(Math.abs(e1 - e0 - planAdd)), true)}${td(verdict(e1 - e0, planAdd), true)}</tr>`;
    secA += `<table style="border-collapse:collapse"><tr>${th('')}${th('Plan', 1)}${th('Actual', 1)}${th('Difference', 1)}${th('Of plan', 1)}</tr>${rows}</table>`;
    secA += `<p style="font-size:13px">CSPs that transacted: <b>${fmt(act.active)}</b>.${pd && pd.kind !== 'Working' ? ` The plan marked this day as ${pd.label || pd.kind.toLowerCase()}, so a lower number is expected.` : ''}</p>`;
  }
  // what the team did that day
  const rm = safe(() => db.prepare('SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? GROUP BY status').all(businessId, reportDay), []);
  const rmTot = rm.reduce((s, r) => s + r.n, 0);
  const rmN = Object.fromEntries(rm.map((r) => [r.status, r.n]));
  const sent = safe(() => sends.sentByDay(db, businessId, reportDay, reportDay)[reportDay], null) || { whatsapp: 0, email: 0, failed: 0 };
  secA += '<p style="font-size:13px;margin-bottom:0"><b>What the team and TARA did</b></p><ul style="font-size:13px;margin-top:2px">';
  secA += rmTot ? `<li>RM calls: ${rmTot} planned, <b>${rmTot - (rmN.open || 0)}</b> marked (${rmN.done || 0} spoken, ${rmN.promised || 0} promised, ${rmN.unreachable || 0} not reachable), ${rmN.open || 0} not marked.</li>` : '<li>RM calls: no call list was recorded for this day.</li>';
  secA += `<li>Messages sent to CSPs: <b>${fmt(sent.whatsapp)}</b> WhatsApp, <b>${fmt(sent.email)}</b> email${sent.failed ? `, ${sent.failed} failed` : ''}.</li></ul>`;
  parts.push(secA);

  // ---- B. the month so far against the plan
  const first = `${month}-01`;
  const mtd = act || latest ? monthToDate(db, businessId, first, reportDay) : null;
  const planCum = plan ? plan.days.filter((d) => d.date <= reportDay).reduce((a, d) => ({ txns: a.txns + d.txns, pmjdy: a.pmjdy + d.pmjdy, apy: a.apy + d.apy, pmjjby: a.pmjjby + d.pmjjby, pmsby: a.pmsby + d.pmsby }), { txns: 0, pmjdy: 0, apy: 0, pmjjby: 0, pmsby: 0 }) : null;
  const eNow = earnedAsOf(db, businessId, reportDay) ?? safe(() => db.prepare("SELECT accrued_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId).accrued_inr, null);
  const fc = safe(() => db.prepare("SELECT projected_inr, as_of FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId), null);
  const pdToDate = planDay(reportDay);
  let secB = `<h3 style="margin:16px 0 6px">2. The month so far (1 to ${dayName(reportDay)})</h3>`;
  if (mtd && planCum && mtd.txns > 0) {
    let rows = '';
    for (const [k, name] of KEYS) rows += `<tr>${td(name)}${td(fmt(planCum[k]), true)}${td(fmt(mtd[k]), true, true)}${td((mtd[k] - planCum[k] >= 0 ? '+' : '') + fmt(mtd[k] - planCum[k]), true)}${td(verdict(mtd[k], planCum[k]), true)}</tr>`;
    if (eNow !== null && pdToDate) rows += `<tr>${td('Commission earned so far')}${td(`₹${pdToDate.earned_cum_lakh.toFixed(1)} L`, true)}${td(lakh(eNow), true, true)}${td((eNow - pdToDate.earned_cum_lakh * 1e5 >= 0 ? '+' : '-') + lakh(Math.abs(eNow - pdToDate.earned_cum_lakh * 1e5)), true)}${td(verdict(eNow, pdToDate.earned_cum_lakh * 1e5), true)}</tr>`;
    secB += `<table style="border-collapse:collapse"><tr>${th('')}${th('Plan to date', 1)}${th('Actual', 1)}${th('Difference', 1)}${th('Of plan', 1)}</tr>${rows}</table>`;
  } else {
    secB += '<p>There is no plan loaded for this month, or no figures yet, so there is nothing to compare month to date.</p>';
  }
  if (fc) {
    const gap = goal - fc.projected_inr;
    secB += `<p style="font-size:13px">At the current pace the month is heading for <b>${lakh(fc.projected_inr)}</b> against the ${lakh(goal)} goal${gap > 0 ? `, <b>${lakh(gap)} short</b>` : ', which meets the goal'} (estimate as of ${fc.as_of}; the bank's confirmed figure replaces it later).</p>`;
  }
  parts.push(secB);

  // ---- C. today
  const pt = planDay(today);
  let secC = `<h3 style="margin:16px 0 6px">3. Today, ${dayName(today)}: what the plan asks</h3>`;
  if (!pt) secC += '<p>There is no plan for today.</p>';
  else if (pt.kind === 'Off') secC += `<p>Non-working day${pt.label ? ` (${pt.label})` : ''}: no RM calls. ${pt.note || ''}</p>`;
  else {
    const c = pt.calls || {};
    const split = [[c.balance, 'balance'], [c.winback, 'win back'], [c.slab, 'SBI bonus'], [c.revive, 'restart'], [c.loans, (c.loan_line || 'loans and recovery').toLowerCase()], [c.top, 'biggest CSPs']].filter((x) => x[0]).map((x) => `<b>${x[0]}</b> ${x[1]}`).join(' · ');
    secC += `<ul style="font-size:13px"><li>Target: <b>${fmt(pt.txns)}</b> transactions, ${fmt(pt.pmjdy)} PMJDY, ${fmt(pt.apy)} APY, ${fmt(pt.pmjjby)} PMJJBY, ${fmt(pt.pmsby)} PMSBY.</li><li>RM calls (150): ${split}.</li>${pt.note ? `<li>${pt.note}</li>` : ''}</ul>`;
  }
  parts.push(secC);

  // ---- C2. what the RMs and others wrote back in the last 24 hours
  const replies = safe(() => mailReply.recent(db, businessId, nowMs - 86400e3), []);
  if (replies.length) {
    const x = (v) => String(v ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
    const items = replies.slice(0, 12).map((r) => `<li><b>${x(r.who)}</b> (${r.kind === 'rm_noon' ? 'about ' + dayName(r.day) : x(r.kind.replace('_', ' '))})${r.topic ? ` on <i>${x(r.topic)}</i>` : ''}: ${x(r.text)}</li>`).join('');
    parts.push(`<h3 style="margin:16px 0 6px">Replies received in the last 24 hours (${replies.length})</h3><ul style="font-size:13px">${items}</ul>`);
  }

  // ---- D. what needs the leaders' attention
  const b = safe(() => briefing.build(db, businessId, nowMs), null);
  const pending = safe(() => db.prepare("SELECT COUNT(*) AS n FROM agent_decision WHERE business_id = ? AND status = 'proposed' AND kind <> 'hold'").get(businessId).n, 0);
  const attention = [];
  const openInstr = safe(() => require('../instructions').openCount(db, businessId), 0);
  if (openInstr) attention.push(`${openInstr} instruction${openInstr === 1 ? '' : 's'} written to the agents on the TARA screen ${openInstr === 1 ? 'is' : 'are'} not answered yet.`);
  if (pending) attention.push(`${pending} decision${pending === 1 ? '' : 's'} proposed by the product agents are waiting for approval.`);
  if (b) for (const s of b.stuck.slice(0, 5)) attention.push(`${s.agent}: ${s.text}`);
  parts.push(`<h3 style="margin:16px 0 6px">4. Needs attention</h3>${attention.length ? `<ul style="font-size:13px">${attention.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<p style="font-size:13px">Nothing stuck. Nothing waiting on you.</p>'}`);

  const ag = safe(() => analyse(db, businessId, plan, reportDay, today, eNow, goal, fc), null);
  const replyLink = `${baseUrl}${mailReply.BASE_PATH}?t=${encodeURIComponent(mailReply.sign({ b: businessId, a: 'leader', w: 'Leadership team', k: 'leader_report', d: today }, nowMs))}`;
  const replyButton = `<p style="margin:18px 0 4px">Anything to tell me, ask me, or change in the plan? Reply here and it comes straight into TARA.</p><p style="margin:8px 0"><a href="${replyLink}" style="background:#0a84c6;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:bold">Reply to TARA</a></p>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:760px"><p>Dear team,</p><p>This is TARA with the daily report for ${dayName(today)}. It sets what we planned against what happened.</p>${ag ? ag.html : ''}${parts.join('')}${replyButton}<p style="margin-top:18px">Regards,<br><b>TARA</b></p></div>`;
  const subject = act
    ? `Daily report ${dayName(today)}: ${dayName(reportDay)} was ${pd ? `${Math.round((act.txns / pd.txns) * 100)}% of plan on transactions` : `${fmt(act.txns)} transactions`}`
    : `Daily report ${dayName(today)}: figures for ${dayName(reportDay)} not in yet`;
  const text = `TARA daily report for ${dayName(today)}. ${act ? `${dayName(reportDay)}: ${fmt(act.txns)} transactions${pd ? ` against a plan of ${fmt(pd.txns)}` : ''}.` : 'Yesterday\'s figures have not arrived.'} Open this mail in HTML to see the full report.`;
  return { day: today, report_day: reportDay, subject, html, text };
}

module.exports = { build, loadPlan };
