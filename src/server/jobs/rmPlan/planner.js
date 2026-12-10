'use strict';

// The RM's daily plan: deterministic, from real numbers only (growth scores,
// the sheet snapshot, TARA's own goals, the rack server's product-level
// commission). No LLM writes a figure here.
//
//   Target   The business wants Rs 1 crore of commission a month. Every CSP's
//            share is its own usual earnings (the larger of its baseline and
//            its latest posted month), scaled so all shares add up to exactly
//            Rs 1 crore. That share is converted to transactions with the CSP's
//            own commission-per-transaction, then spread over the WORKING days
//            left in the month (no Sundays, no holidays) after what the CSP has
//            already done this month.
//   Who      Each RM's CSPs ranked by the rupees at stake: how far below usual
//            their earnings fell, or how far behind this month's pace they are,
//            whichever is bigger (x1.5 if they have fallen two months running);
//            a CSP with no transactions at all this month wins a tie.
//            CSPs called in the last two days, or already handled in the last
//            two working days, are skipped so the list rotates instead of
//            nagging the same people.
//   What     Talking points drawn from the same data: the commission drop, the
//            product lines that fell, the pace so far, the daily target, any
//            scheme gap, terminal/login/mATM status and the last call's remark.

const crypto = require('node:crypto');
const scoring = require('../growthScoring/scoring');
const calendar = require('./calendar');
const loanLines = require('./loanLines');
const sheetMap = require('../../sourceSync/sheetMap');
const opportunities = require('../opportunities/runner');
const dfsRule = require('../opportunities/dfs');
const sbi = require('../../org/sbi');
const areaWatch = require('../../areaWatch');

const BUSINESS_MONTHLY_TARGET_INR = 1_00_00_000; // the default; a business can set its own (businessSettings)
const businessSettings = require('../../businessSettings/store');
const DEFAULT_CALLS_PER_RM = Number(process.env.RM_DAILY_CALLS) || 50;
const MIN_RECOVERABLE_INR = 100;
// SBI's inactivity rule may take at most this share of an RM's calls in a day (org/sbi.js); the rest of the day stays for recovering earnings.
const SBI_MAX_SHARE = 0.4;
// A CSP whose latest posted commission fell this much below its best of the two months before is a "sharp fall":
// called first, biggest fall first (September 2026 came in poor: 275 CSPs earned less than in July).
const DROP_MIN_INR = Number(process.env.RM_DROP_MIN_INR) || 1000;
const DROP_URGENT_INR = Number(process.env.RM_DROP_URGENT_INR) || 5000;
const REACTIVATIONS_PER_RM = Number(process.env.RM_DAILY_REACTIVATIONS) || 5;
const RECENT_CALL_DAYS = 2;
const DONE_REST_DAYS = 3; // after a real conversation, leave the CSP alone this long
const PROMISE_WAIT_DAYS = 2; // after "will do", wait this long, then follow up
const MAX_RETRIES = 3; // unreachable this many days running -> pause
const SCHEME_REFS = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const istDate = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabelOf = (isoDate) => `${MONTH_ABBR[Number(isoDate.slice(5, 7)) - 1]}-${isoDate.slice(2, 4)}`;

function newest(rows) {
  return [...rows].sort((a, b) => scoring.parseMonth(b.month) - scoring.parseMonth(a.month))[0] || null;
}

// "DD/MM/YYYY" -> "YYYY-MM-DD" (null if it is not that shape).
function dmyToIso(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

// Most recent logged call on or before planDate, from the sheet's per-date columns.
function lastCall(history, planDate) {
  // history: the sheet's calling log for one CSP (sheet_call_log rows, newest first); the latest call on or before the plan date
  const h = (history || []).find((x) => x.call_date <= planDate);
  return h ? { date: h.call_date, status: h.status || '', remarks: h.remarks || '', owner: h.owner || '' } : null;
}

function loadHolidays(db, businessId) {
  return new Map(db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ?').all(businessId).map((r) => [r.date, r.name]));
}

function groupBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

// Plain names for the commission lines (the source database shouts them in capitals).
function friendlyProduct(name) {
  const n = String(name || '').trim();
  if (/rural commission/i.test(n)) return 'the rural commission bonus';
  return n
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (['aeps', 'dfs', 'atm', 'upi', 'dmt', 'cms', 'matm'].includes(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

// Short, plain lines an RM can read at a glance (at most five): what happened to this CSP's
// earnings, how this month is going, what to ask for, and anything open from the last call.
function talkPoints(c) {
  const pts = [];
  const o = c.rule && c.rule.last;
  if (c.rule && c.rule.followUp && o) pts.push(`You spoke on ${o.date}${o.note ? ` (“${o.note}”)` : ''} and they said they would act. Ask if it happened.`);
  if (c.rule && c.rule.retry && o) pts.push(`You could not reach them on ${o.date}. Try again today.`);
  // SBI's directives (org/sbi.js), when they have been fed for this business
  if (c.sbi && c.sbiInactive) pts.push(`${c.sbiNever ? `No transaction since ${c.sbiSince}, where SBI's daily data starts (${c.sbiDays}+ days).` : `No transaction for ${c.sbiDays} days.`} SBI's rule: a CSP inactive for more than ${c.sbi.inactive_after_days} days is followed up first, and BCs must keep inactive CSPs under ${c.sbi.inactive_max_pct}%. Find out what is stopping them and help them start today.`);
  if (c.sbi && c.sbi.nominee.active) pts.push(`SBI campaign until ${c.sbi.nominee.until_label}: ₹${c.sbi.nominee.incentive_inr} for every nominee updated in a BSBD account (${c.sbi.nominee.days_left} days left). Ask them to update nominees for their customers: extra income for them, and SBI wants ${c.sbi.nominee.target_pct}% done.`);
  if (c.slab > 0 && c.slabDetail) {
    pts.push(`SBI's sheet: they earn ${inr(c.slabDetail.current)} on balance now and could earn ${inr(c.slabDetail.potential)} (+${inr(c.slab)} a month). Ask customers to keep a higher balance${c.slabDetail.deposit > 0 ? ` — about ${inr(c.slabDetail.deposit)} more` : ''}.`);
  }
  let focusListedGaps = false;
  if (c.dfsGain > 0 && c.dfsDetail) {
    const d = c.dfsDetail;
    const target = dfsRule.byName(d.target_slab);
    const now = dfsRule.slabFromCounts(c.counts || {});
    const plan = target ? dfsRule.planToSlab(c.counts || {}, target) : null;
    const worth = `₹${d.target_inr.toLocaleString('en-IN')} extra incentive${d.abm_gain > 0 ? ` and average-balance commission at ${d.target_abm_pct}% (about ₹${d.abm_gain.toLocaleString('en-IN')} more)` : ''}`;
    if (plan && plan.already) {
      pts.push(`Focus products: they have already reached ${d.target_slab} this month (${worth}). Keep the counts up to month end.`);
    } else if (plan) {
      const need = plan.pick.map((r) => (r.more === 0 ? `${r.scheme.toUpperCase()} done (${r.have})` : `${r.scheme.toUpperCase()} ${r.more} more (${r.have} of ${r.threshold})`)).join(', ');
      pts.push(`Focus products: target is ${d.target_slab} (${worth}); it needs 3 of the 4 schemes: ${need}.${now ? ` Right now they are at ${now.name}.` : ''}`);
    } else {
      pts.push(`Focus products: their target is ${d.target_slab} (${worth}).`);
    }
    focusListedGaps = true;
  }
  if (c.ruralLost) pts.push(`Missed the ₹2,000 rural bonus in ${c.ruralLost.missed_in} (earned it in ${c.ruralLost.earned_in}). Check login days and transactions early this month.`);
  if (c.dormant) pts.push('No transaction this month yet. Check that the kiosk is open and the machine is working.');
  else if (c.act) pts.push(`${Math.round(c.act.revenue)} transactions so far this month; about ${Math.round(c.act.comparator)} should be done by now.`);
  if (c.comm && c.drop >= DROP_MIN_INR && c.dropFrom) pts.push(`Earnings fell ${inr(c.drop)}: ${inr(c.dropFrom.revenue)} in ${c.dropFrom.month}, only ${inr(c.comm.revenue)} in ${c.comm.month}${c.tripwire ? ' (below usual two months in a row)' : ''}.`);
  else if (c.comm) pts.push(`Last month they earned ${inr(c.comm.revenue)}; usually ${inr(c.comm.comparator)}${c.tripwire ? ' (below usual two months in a row)' : ''}.`);
  const drop = c.fell[0];
  if (drop) pts.push(`Biggest drop: ${friendlyProduct(drop.product)}, ${inr(drop.before)} down to ${inr(drop.after)}.`);
  if (c.dailyTxns > 0) pts.push(`Ask for ${c.dailyTxns} transactions a day from now (about ${inr(c.dailyInr)} a day).`);
  if (c.gaps.length && !focusListedGaps) {
    // with SBI's directives the schemes that carry the most scorecard marks come first, and the marks are shown
    const gaps = c.sbi ? [...c.gaps].sort((x, y) => ((c.sbi.marks[y.ref] || 0) - (c.sbi.marks[x.ref] || 0)) || (y.remaining - x.remaining)) : c.gaps;
    const line = gaps.slice(0, 3).map((g) => `${g.name} ${g.remaining}${g.inr ? ` (₹${g.inr.toLocaleString('en-IN')})` : ''}${c.sbi && c.sbi.marks[g.ref] ? ` (${c.sbi.marks[g.ref]} SBI scorecard marks)` : ''}`).join(', ');
    pts.push(`Still to do this month: ${line}.`);
  }
  const s = c.snapshot || {};
  const terminal = s['Terminal Status'];
  if (terminal && !/^active$/i.test(terminal.trim())) pts.push(`Terminal is "${terminal}". Find out why.`);
  const login = dmyToIso(s['Last login date']);
  if (login && daysBetween(login, c.planDate) >= 5) pts.push(`Has not logged in for ${daysBetween(login, c.planDate)} days.`);
  return pts.slice(0, c.sbi ? 6 : 5);
}

function openingLine(c) {
  const first = String(c.name || '').trim().split(/\s+/)[0];
  const parts = [`Namaste ${first} ji, Eko se ${c.rm} bol rahe hain.`];
  if (c.rule && c.rule.followUp) parts.push('Pichhli baar aapne kaam karne ko kaha tha — kya hua?');
  else if (c.rule && c.rule.retry) parts.push('Pichhli baar baat nahi ho payi thi.');
  if (c.dormant) parts.push('Is mahine abhi tak koi transaction nahi hua. Kiosk theek chal raha hai na?');
  else if (c.comm && c.comm.status === 'degrow') {
    parts.push(`Pichhle mahine aapki kamai ${inr(c.comm.revenue)} rahi, aam taur par ${inr(c.comm.comparator)} hoti hai.${c.dailyTxns ? ` Roz ${c.dailyTxns} transaction karenge to theek ho jayega.` : ''} Koi dikkat ho to batayein.`);
  } else {
    parts.push(`Is mahine ka kaam thoda peeche hai.${c.dailyTxns ? ` Roz ${c.dailyTxns} transaction ka target rakhein.` : ''} Koi madad chahiye to batayein.`);
  }
  return parts.join(' ');
}

// source: opaque product-ledger function (code, [olderMonthLabel, newerMonthLabel]) -> [{ product, <month>: inr }]
const { productDirectives } = require('../productAgents/directives');

function buildRmPlans(db, { businessId, planDate, nowMs = Date.now(), productLedger = null, lookupMobile = null, callsPerRm = DEFAULT_CALLS_PER_RM, trigger = 'scheduled' }) {
  const holidays = loadHolidays(db, businessId);
  const directives = productDirectives(db, businessId, planDate); // CSPs an approved product-agent decision wants called (empty when none)
  const areaRisk = areaWatch.cspRisk(db, businessId, planDate);
  const status = calendar.dayStatus(planDate, holidays);
  const working = status.working;
  const inMonth = calendar.workingDaysOfMonth(planDate, holidays).length;
  // On a rest day the daily figure shown is the NEXT working day's, so the RM
  // still knows what is expected when they are back.
  const effectiveDate = working ? planDate : calendar.nextWorkingDay(planDate, holidays) || planDate;
  const left = Math.max(1, calendar.workingDaysLeft(effectiveDate, holidays));
  // today's share of what is still to do: shaped by the month's rhythm (busy week, quiet Saturdays), not a flat 1/left
  const share = calendar.dayShare(effectiveDate, holidays);

  const scoreRows = (metric) =>
    groupBy(db.prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND level = 'csp'").all(businessId, metric), (r) => r.node_key);
  const comm = scoreRows('commission');
  const act = scoreRows('activity');
  if (comm.size === 0 && act.size === 0) return { error: 'growth scores not available yet' };

  const mes = db
    .prepare("SELECT id, external_ref, full_name, phone_e164, rm_name FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active' AND rm_name IS NOT NULL AND trim(rm_name) != ''")
    .all(businessId);
  const snaps = new Map(sheetMap.asRecords(db, businessId).map((r) => [r.ref, r.d]));
  const calls = sheetMap.callMap(db, businessId);
  // Terminals the sheet marks Inactive are not in TARA (the daily syncs take Active
  // terminals only) but still belong to an RM and are lost revenue: they become
  // a few "reactivate" calls a day, separate from the earnings-based list.
  const inactiveByRm = new Map();
  for (const r of sheetMap.asRecords(db, businessId, { onlyUnlinked: true })) {
    const d = r.d;
    const rm = String(d['Relationship Manager'] || '').trim();
    if (!rm || !/^inactive$/i.test(String(d['Terminal Status'] || '').trim())) continue;
    // A terminal the CSP has surrendered or closed is not coming back — no reactivation call.
    if (/surrender|closed|closure|terminat|exit|discontinu/i.test(String(d['Terminal Remarks'] || ''))) continue;
    const c = newest(comm.get(r.ref) || []);
    if (!inactiveByRm.has(rm)) inactiveByRm.set(rm, []);
    inactiveByRm.get(rm).push({ ref: r.ref, d, base: c ? c.baseline : 0, last: lastCall(calls.get(r.ref), planDate) });
  }
  // Per-CSP levers found by the Opportunity Engine (balance-slab uplift, lost rural bonus, PMJJBY value).
  let opp = new Map();
  try {
    opp = opportunities.perCspMap(db, { businessId });
  } catch {
    opp = new Map(); // engine not migrated/run yet: plan from earnings and pace alone
  }
  const tripped = new Set(db.prepare("SELECT node_key FROM growth_escalation WHERE business_id = ? AND metric = 'commission' AND level = 'csp' AND resolved_at IS NULL").all(businessId).map((r) => r.node_key));
  const goals = groupBy(
    db
      .prepare(
        `SELECT g.micro_entrepreneur_id AS me_id, pa.external_ref AS ref, pa.name AS name, g.target_value AS target, g.progress_value AS progress
           FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
          WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref IN (${SCHEME_REFS.map(() => '?').join(',')})`
      )
      .all(businessId, ...SCHEME_REFS),
    (r) => r.me_id
  );
  // What the RMs recorded in the last two weeks. The plan adapts to it: someone you spoke to is
  // left alone for a few days, a "will do" gets a follow-up call, and "not reachable" is tried again.
  const outcomes = groupBy(
    db
      .prepare("SELECT external_ref, plan_date AS date, status, note FROM rm_daily_plan WHERE business_id = ? AND status != 'open' AND plan_date < ? AND plan_date >= ? ORDER BY plan_date DESC")
      .all(businessId, planDate, calendar.addDays(planDate, -14)),
    (r) => r.external_ref
  );
  const outcomeRule = (ref) => {
    const list = outcomes.get(ref);
    if (!list || !list.length) return null;
    const o = list[0];
    const days = daysBetween(o.date, planDate);
    if (o.status === 'done') {
      return days < DONE_REST_DAYS ? { skip: true, last: o, reason: `You spoke on ${o.date}${o.note ? ` (“${o.note}”)` : ''} — left alone for ${DONE_REST_DAYS} days to see the effect.` } : { last: o };
    }
    if (o.status === 'promised') {
      return days < PROMISE_WAIT_DAYS ? { skip: true, last: o, reason: `They promised to act when you spoke on ${o.date} — giving them ${PROMISE_WAIT_DAYS} days.` } : { followUp: true, last: o };
    }
    // unreachable: try again, until it has failed several days running
    let attempts = 0;
    for (const x of list) {
      if (x.status !== 'unreachable') break;
      attempts += 1;
    }
    return attempts >= MAX_RETRIES && days < 3
      ? { skip: true, last: o, reason: `Not reachable ${attempts} times — paused for 3 days (try WhatsApp instead).` }
      : { retry: true, attempts, last: o };
  };

  // SBI's directives, once fed for this business (org/sbi.js): the 7-day inactivity rule, the nominee campaign, and what each scheme is worth on SBI's scorecard.
  // Without the feed none of this applies and the plan is exactly what it was.
  const sbiRules = sbi.rules(db, businessId, nowMs);
  let sbiLast = new Map();
  let sbiWindowStart = null;
  if (sbiRules.fed) {
    try { const live = sbi.liveInactivity(db, businessId, nowMs); sbiLast = live.lastBy; sbiWindowStart = live.window_start; } catch { sbiLast = new Map(); }
  }
  // SBI's own definition of inactive: days since the last transaction in its daily report. A CSP with none in the whole of that data counts from where the data starts.
  const sbiFor = (ref) => {
    if (!sbiRules.fed || !sbiLast.has(ref)) return { sbi: sbiRules.fed ? sbiRules : null, sbiDays: null, sbiNever: false, sbiSince: null, sbiInactive: false };
    const last = sbiLast.get(ref);
    const never = !last;
    const days = daysBetween(never ? sbiWindowStart : last, planDate);
    return { sbi: sbiRules, sbiDays: days, sbiNever: never, sbiSince: never ? sbiWindowStart : last, sbiInactive: days > sbiRules.inactive_after_days };
  };

  // ---- per-CSP numbers ----
  const latestComm = (ref) => newest((comm.get(ref) || []));
  // The open month's row counts as "this month" only when it is this month's. On the first day of a month, before the growth scores have opened it,
  // the open row is still last month's, and October's transactions must not be taken off November's target.
  const curLabel = monthLabelOf(effectiveDate);
  const isCur = (a) => Boolean(a && a.provisional && a.month === curLabel);
  const latestAct = (ref) => {
    const rows = act.get(ref) || [];
    return rows.find((r) => r.provisional && r.month === curLabel) || newest(rows);
  };
  const raw = new Map();
  let rawTotal = 0;
  let commTotal = 0;
  let actPrevTotal = 0;
  for (const me of mes) {
    const c = latestComm(me.external_ref);
    const base = c ? Math.max(c.baseline, c.revenue) : 0;
    raw.set(me.external_ref, base);
    rawTotal += base;
  }
  const refMonth = (() => {
    const any = [...comm.values()].map(newest).filter(Boolean)[0];
    return any ? any.month : null;
  })();
  for (const [ref, rows] of comm) {
    const c = newest(rows);
    const a = (act.get(ref) || []).find((r) => r.month === (c && c.month));
    if (c && a) {
      commTotal += c.revenue;
      actPrevTotal += a.revenue;
    }
  }
  const avgRps = actPrevTotal > 0 ? commTotal / actPrevTotal : 0;
  const k = rawTotal > 0 ? businessSettings.monthlyGoal(db, businessId) / rawTotal : 0;

  const csps = mes.map((me) => {
    const c = latestComm(me.external_ref);
    const a = latestAct(me.external_ref);
    const aPrev = c ? (act.get(me.external_ref) || []).find((r) => r.month === c.month) : null;
    const rps = c && aPrev && aPrev.revenue > 0 && c.revenue > 0 ? c.revenue / aPrev.revenue : avgRps;
    const targetInr = (raw.get(me.external_ref) || 0) * k;
    const targetTxns = rps > 0 ? targetInr / rps : 0;
    const mtd = isCur(a) ? a.revenue : 0;
    const dailyTxns = Math.max(0, Math.ceil((targetTxns - mtd) * share));
    const gapComm = c ? Math.max(0, c.comparator - c.revenue) : 0;
    // fall from the best of the two months before the latest posted one
    const history = comm.get(me.external_ref) || [];
    const earlier = c ? history.filter((r) => scoring.parseMonth(r.month) < scoring.parseMonth(c.month)).sort((x, y) => scoring.parseMonth(y.month) - scoring.parseMonth(x.month)).slice(0, 2) : [];
    const best = earlier.reduce((m, r) => (m === null || r.revenue > m.revenue ? r : m), null);
    const drop = c && best ? Math.max(0, best.revenue - c.revenue) : 0;
    const gapPace = isCur(a) ? Math.max(0, a.comparator - a.revenue) * rps : 0;
    const tripwire = tripped.has(me.external_ref);
    const dormant = Boolean(isCur(a) && a.revenue === 0 && a.comparator > 0);
    const lev = opp.get(me.external_ref) || {};
    const slab = lev.avg_balance_slab ? lev.avg_balance_slab.monthly_inr : 0;
    const pmRate = lev.pmjjby && lev.pmjjby.detail ? lev.pmjjby.detail.rate : 0;
    // "Upside" in rupees a month: return to their own usual, plus what SBI's sheet says a higher
    // balance slab would add. Both are real, per-CSP figures.
    const dfsGain = lev.dfs_slab ? lev.dfs_slab.monthly_inr : 0;
    const recoverable = Math.max(gapComm, gapPace, drop) * (tripwire ? 1.5 : 1) + slab + dfsGain;
    const snapshot = snaps.get(me.external_ref) || null;
    return {
      me, rm: me.rm_name.trim(), name: me.full_name, drop, dropFrom: best ? { month: best.month, revenue: best.revenue } : null, comm: c, act: isCur(a) ? a : null, tripwire, dormant,
      rps, targetInr, targetTxns, mtd, dailyTxns, dailyInr: dailyTxns * rps, recoverable, slab, dfsGain, dfsDetail: lev.dfs_slab ? lev.dfs_slab.detail : null, slabDetail: lev.avg_balance_slab ? lev.avg_balance_slab.detail : null, ruralLost: lev.rural_bonus ? lev.rural_bonus.detail : null, snapshot,
      last: lastCall(calls.get(me.external_ref), planDate), planDate,
      counts: Object.fromEntries((goals.get(me.id) || []).map((g) => [g.ref, g.progress])),
      gaps: (goals.get(me.id) || []).map((g) => ({ ref: g.ref, name: g.name, remaining: Math.max(0, Math.round(g.target - g.progress)), inr: g.ref === 'pmjjby' && pmRate ? Math.round(Math.max(0, g.target - g.progress) * pmRate) : null })).filter((g) => g.remaining > 0).sort((x, y) => y.remaining - x.remaining),
      ...sbiFor(me.external_ref),
      fell: [],
    };
  });

  // ---- per RM ----
  const targets = [];
  const plans = [];
  const decisions = [];
  const byRm = groupBy(csps, (c) => c.rm);
  const loanLine = working ? loanLines.lineFor(planDate, calendar.workingDaysOfMonth(planDate, holidays)) : null;
  const periods = (() => {
    const c = [...comm.values()].map(newest).find(Boolean);
    return c ? c.month : refMonth;
  })();
  const prevLabel = periods ? scoring.monthLabel(scoring.parseMonth(periods) - 1) : null;

  for (const [rm, list] of byRm) {
    // The agent's decision for every CSP of this RM: call today, or leave today — and why.
    const counts = { considered: list.length, selected: 0, on_pace: 0, recent_call: 0, recent_done: 0, over_capacity: 0 };
    const decide = (c, decision, kind, reason) => {
      if (working) decisions.push({ businessId, planDate, externalRef: c.me.external_ref, rm, decision, kind, reason, recoverable: c.recoverable });
    };
    const eligible = [];
    for (const c of list) {
      if (!(c.recoverable >= MIN_RECOVERABLE_INR || c.dormant || c.drop >= DROP_MIN_INR || c.sbiInactive || directives.has(c.me.external_ref))) {
        counts.on_pace += 1;
        decide(c, 'skipped', 'on_pace', "On pace — earnings and this month's transactions are at their usual level, nothing to chase.");
      } else if (outcomeRule(c.me.external_ref) && outcomeRule(c.me.external_ref).skip) {
        counts.recent_done += 1;
        decide(c, 'skipped', 'recent_done', outcomeRule(c.me.external_ref).reason);
      } else if (c.last && daysBetween(c.last.date, planDate) < RECENT_CALL_DAYS) {
        counts.recent_call += 1;
        decide(c, 'skipped', 'recent_call', `Called on ${c.last.date} (sheet calling log) — rotated out for now.`);
      } else {
        c.rule = outcomeRule(c.me.external_ref);
        eligible.push(c);
      }
    }
    // SBI's rule gets at most 40% of the day, the CSPs inactive the shortest time first (the easiest to bring back); the others wait their turn
    const maxSbi = Math.max(1, Math.ceil(callsPerRm * SBI_MAX_SHARE));
    const sbiOrder = eligible.filter((c) => c.sbiInactive).sort((a, b) => (Number(a.sbiNever) - Number(b.sbiNever)) || (a.sbiDays - b.sbiDays));
    for (const c of sbiOrder.slice(maxSbi)) {
      c.sbiInactive = false;
      if (!(c.recoverable >= MIN_RECOVERABLE_INR || c.dormant || c.drop >= DROP_MIN_INR)) {
        eligible.splice(eligible.indexOf(c), 1);
        counts.over_capacity += 1;
        decide(c, 'skipped', 'over_capacity', `No transaction for ${c.sbiNever ? `${c.sbiDays}+` : c.sbiDays} days (SBI's rule) but outside today's ${maxSbi} SBI follow-ups for ${rm}: first in line when capacity frees up.`);
      }
    }
    // sharp falls first, the biggest fall first; everyone else by the money at stake
    const fell = (c) => c.drop >= DROP_MIN_INR;
    eligible.sort((a, b) => (Number(b.sbiInactive) - Number(a.sbiInactive)) || (Number(directives.has(b.me.external_ref)) - Number(directives.has(a.me.external_ref))) || (Number(fell(b)) - Number(fell(a))) || (fell(a) && fell(b) ? b.drop - a.drop : 0) || (b.recoverable - a.recoverable) || (Number(b.dormant) - Number(a.dormant)));
    const picked = working ? eligible.slice(0, callsPerRm) : [];
    counts.selected = picked.length;
    if (working) {
      for (const c of eligible.slice(callsPerRm)) {
        counts.over_capacity += 1;
        decide(c, 'skipped', 'over_capacity', `Behind (${inr(c.recoverable)} at stake) but outside today's top ${callsPerRm} for ${rm} — first in line when capacity frees up.`);
      }
    }
    const p75 = picked.length ? picked[Math.floor(picked.length / 4)].recoverable : 0;

    const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2 };
    const hit = (c) => Number(areaRisk.has(c.me.external_ref)); // bad weather or a bank strike there today: called later within the same priority, never dropped
    const prioOf = (c) => (c.rule && c.rule.retry ? 'urgent' : c.tripwire || c.dormant || c.sbiInactive || c.drop >= DROP_URGENT_INR ? 'urgent' : c.rule && c.rule.followUp ? 'high' : c.drop >= DROP_MIN_INR || c.recoverable >= p75 ? 'high' : 'normal');
    // Call-first CSPs on top; within a priority, the most money at stake first.
    const ranked = picked
      .map((c) => ({ c, priority: prioOf(c) }))
      .sort((x, y) => PRIORITY_ORDER[x.priority] - PRIORITY_ORDER[y.priority] || hit(x.c) - hit(y.c) || (Number(y.c.sbiInactive) - Number(x.c.sbiInactive)) || (y.c.drop >= DROP_MIN_INR ? y.c.drop : 0) - (x.c.drop >= DROP_MIN_INR ? x.c.drop : 0) || y.c.recoverable - x.c.recoverable);

    ranked.forEach(({ c, priority }, i) => {
      if (productLedger && c.comm && prevLabel) {
        c.fell = productLedger(c.me.external_ref, [prevLabel, periods])
          .map((p) => ({ product: p.product, before: p[prevLabel] || 0, after: p[periods] || 0 }))
          .filter((p) => p.before - p.after > 500)
          .sort((x, y) => (y.before - y.after) - (x.before - x.after));
      }
      const reasons = [];
      for (const d of directives.get(c.me.external_ref) || []) reasons.push(d.text);
      if (c.sbiInactive) reasons.push(`SBI rule: ${c.sbiNever ? `no transaction since ${c.sbiSince}, where SBI's daily data starts (${c.sbiDays}+ days)` : `no transaction for ${c.sbiDays} days`} (over ${c.sbi.inactive_after_days} days is followed up first; SBI wants inactive CSPs under ${c.sbi.inactive_max_pct}%)`);
      if (c.rule && c.rule.retry) reasons.push('Could not reach last time — try again');
      if (c.rule && c.rule.followUp) reasons.push('Promised to act — check if it happened');
      if (c.dfsGain > 0) reasons.push(`Focus-product slab: can earn ${inr(c.dfsGain)} more a month`);
      if (c.slab > 0) reasons.push(`Can earn ${inr(c.slab)} more a month on a higher balance slab`);
      if (c.dormant) reasons.push('No transactions this month');
      if (c.drop >= DROP_MIN_INR && c.dropFrom) reasons.push(`Earnings fell ${inr(c.drop)}: ${inr(c.dropFrom.revenue)} in ${c.dropFrom.month} down to ${inr(c.comm.revenue)}`);
      if (c.tripwire) reasons.push('Earnings below usual two months running');
      else if (c.comm && c.comm.status === 'degrow') reasons.push('Earnings below usual last month');
      if (c.act && c.act.status === 'degrow' && !c.dormant) reasons.push('Behind this month\'s pace');
      if (c.slab > 0 && reasons.length > 1) reasons.push(reasons.shift());
      const ar = areaRisk.get(c.me.external_ref);
      if (ar) {
        if (ar.flags.length) reasons.push(`Weather today in ${ar.place}: ${ar.flags.join(', ').toLowerCase()}. Activity will be low there, so this call is placed later in the list: try again later in the day`);
        if (ar.strike) reasons.push(`SBI strike in this area today: ${ar.strike}`);
      }
      c.rank = i + 1;
      decide(c, 'called', 'called', `Rank ${i + 1}, ${priority}: ${(reasons.length ? reasons : ['Below its monthly share of the target']).join('; ')} (about ${inr(c.recoverable)} at stake).`);
      plans.push({
        id: crypto.randomUUID(), businessId, planDate, rm, externalRef: c.me.external_ref, meId: c.me.id, name: c.name, phone: c.me.phone_e164 || null,
        rank: i + 1, priority, dailyTxns: c.dailyTxns, dailyInr: c.dailyInr, recoverable: c.recoverable,
        reasons: reasons.length ? reasons : ['Below its monthly share of the target'], talkPoints: [...(directives.get(c.me.external_ref) || []).map((d) => d.text), ...talkPoints({ ...c, rm })], opening: openingLine({ ...c, rm }),
      });
    });

    // Today's loan / recovery line (see loanLines.js): carried by the last few calls on the list, so it never displaces an urgent call
    if (working && loanLine) {
      const carry = Math.min(loanLines.perRm(byRm.size), plans.filter((q) => q.rm === rm && q.planDate === planDate).length);
      const mine = plans.filter((q) => q.rm === rm && q.planDate === planDate);
      for (const q of mine.slice(mine.length - carry)) {
        q.reasons = [...q.reasons, `Loan line of the day: ${loanLine.name}`];
        q.talkPoints = [...q.talkPoints, `Also today (${loanLine.name}): ${loanLine.ask} Say: "${loanLine.opening}" Record the count in the call outcome.`];
        q.loanLine = loanLine.key;
      }
      counts.loan_line = carry;
    }

    // Reactivation calls (inactive terminals): best former earners first, skipping
    // anyone called/handled recently so the list rotates.
    let reactivation = 0;
    if (working) {
      const planned = new Set(plans.map((q) => q.externalRef)); // a CSP already on someone's list today is not added again as a reactivation
      const pool = (inactiveByRm.get(rm) || [])
        .filter((x) => !planned.has(x.ref) && !(outcomeRule(x.ref) && outcomeRule(x.ref).skip) && !(x.last && daysBetween(x.last.date, planDate) < RECENT_CALL_DAYS))
        .sort((a, b) => b.base - a.base || a.ref.localeCompare(b.ref))
        .slice(0, REACTIVATIONS_PER_RM);
      pool.forEach((x, i) => {
        const remarks = String(x.d['Terminal Remarks'] || '').trim();
        const place = [x.d['Branch Name'], x.d['District']].filter(Boolean).join(', ');
        const pts = [
          `Terminal is marked Inactive${remarks ? ` — remark: "${remarks}"` : ''}.`,
          place ? `Branch / place: ${place}.` : null,
          x.base > 0 ? `It earned about ${inr(x.base)} a month when it was running.` : 'No commission recorded in the recent months.',
          'Find out why it is off (device or network problem, branch link pending, or the CSP has stopped) and record it in the outcome.',
          x.last ? `Last call ${x.last.date}${x.last.status ? ` (${x.last.status})` : ''}${x.last.remarks ? `: ${x.last.remarks}` : ''}.` : null,
        ].filter(Boolean);
        const name = x.d['CSP Name'] || x.ref;
        const mobile = lookupMobile ? lookupMobile(x.ref) : null;
        plans.push({
          id: crypto.randomUUID(), businessId, planDate, rm, externalRef: x.ref, meId: null, name, phone: mobile && /^\d{10}$/.test(String(mobile)) ? `+91${mobile}` : null,
          rank: picked.length + i + 1, priority: 'normal', dailyTxns: 0, dailyInr: 0, recoverable: x.base,
          reasons: ['Terminal inactive — reactivate'], talkPoints: pts,
          opening: `Namaste ${String(name).trim().split(/\s+/)[0]} ji, Eko se ${rm} baat kar rahe hain. Aapka kiosk terminal abhi inactive dikh raha hai — kya dikkat hai? Hum use dobara chalu karwane mein madad karenge.`,
        });
        decisions.push({ businessId, planDate, externalRef: x.ref, rm, decision: 'called', kind: 'reactivation', reason: `Inactive terminal${remarks ? ` (${remarks})` : ''} — on today's reactivation list.`, recoverable: x.base });
        reactivation += 1;
      });
    }
    counts.reactivation = reactivation;

    targets.push({
      businessId, planDate, rm, working, note: working ? null : status.reason, inMonth, left: working ? left : 0,
      monthlyInr: list.reduce((s, c) => s + c.targetInr, 0),
      monthlyTxns: list.reduce((s, c) => s + c.targetTxns, 0),
      mtdTxns: list.reduce((s, c) => s + c.mtd, 0),
      estMtdInr: list.reduce((s, c) => s + c.mtd * c.rps, 0),
      dailyTxns: list.reduce((s, c) => s + c.dailyTxns, 0),
      dailyInr: list.reduce((s, c) => s + c.dailyInr, 0),
      cspCount: list.length, calls: picked.length, potential: picked.reduce((s, c) => s + c.recoverable, 0), counts,
    });
  }
  return { targets, plans, decisions, working, reason: status.reason, nowMs };
}

function persistRmPlans(db, built, nowMs) {
  const { targets, plans, decisions = [] } = built;
  const planDate = (targets[0] || plans[0] || {}).planDate;
  const businessId = (targets[0] || plans[0] || {}).businessId;
  if (!planDate) return { rms: 0, calls: 0 };
  db.exec('BEGIN');
  try {
    // Regenerating the same day keeps whatever the RMs already recorded.
    db.prepare("DELETE FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND status = 'open'").run(businessId, planDate);
    db.prepare('DELETE FROM rm_day_target WHERE business_id = ? AND plan_date = ?').run(businessId, planDate);
    const kept = new Set(db.prepare('SELECT external_ref FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?').all(businessId, planDate).map((r) => r.external_ref));
    const insPlan = db.prepare(
      `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, micro_entrepreneur_id, csp_name, phone, rank, priority, daily_target_txns, daily_target_inr,
         recoverable_inr, reasons, talk_points, opening_line, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let calls = 0;
    for (const p of plans) {
      if (kept.has(p.externalRef)) continue;
      kept.add(p.externalRef); // one call per CSP per day, whoever listed it first
      insPlan.run(p.id, p.businessId, p.planDate, p.rm, p.externalRef, p.meId, p.name, p.phone, p.rank, p.priority, p.dailyTxns, p.dailyInr, p.recoverable,
        JSON.stringify(p.reasons), JSON.stringify(p.talkPoints), p.opening, nowMs);
      calls += 1;
    }
    const insT = db.prepare(
      `INSERT INTO rm_day_target (business_id, plan_date, rm_name, is_working_day, day_note, working_days_in_month, working_days_left, monthly_target_inr, monthly_target_txns,
         mtd_txns, est_mtd_inr, daily_target_txns, daily_target_inr, csp_count, calls_planned, potential_inr, generated_at, decisions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of targets) {
      const total = db.prepare('SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ?').get(businessId, planDate, t.rm).n;
      insT.run(t.businessId, t.planDate, t.rm, t.working ? 1 : 0, t.note, t.inMonth, t.left, t.monthlyInr, t.monthlyTxns, t.mtdTxns, t.estMtdInr, t.dailyTxns, t.dailyInr, t.cspCount, total, t.potential, nowMs, JSON.stringify(t.counts));
    }
    db.prepare('DELETE FROM rm_plan_decision WHERE business_id = ? AND plan_date = ?').run(businessId, planDate);
    const insD = db.prepare('INSERT OR IGNORE INTO rm_plan_decision (business_id, plan_date, external_ref, rm_name, decision, kind, reason, recoverable_inr, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const d of decisions) insD.run(d.businessId, d.planDate, d.externalRef, d.rm, d.decision, d.kind, d.reason, d.recoverable, nowMs);
    db.prepare('DELETE FROM rm_plan_decision WHERE business_id = ? AND plan_date < ?').run(businessId, calendar.addDays(planDate, -30));
    db.exec('COMMIT');
    return { rms: targets.length, calls };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { buildRmPlans, persistRmPlans, loadHolidays, lastCall, talkPoints, openingLine, istDate, BUSINESS_MONTHLY_TARGET_INR };
