'use strict';

const calendar = require('../../jobs/rmPlan/calendar');
const planner = require('../../jobs/rmPlan/planner');

// What the Insights agent can tell about one CSP's one scheme, from facts rather than from a count of messages. Each scenario is a named situation with its own test,
// its own evidence (the numbers it was judged on), and, where something can be done, the one change it asks for. There is no AI here: the same facts always give the
// same diagnosis, so a diagnosis can be explained, counted and checked.
//
// What a recommendation can do is limited on purpose to what the planner already honours:
//   raise  push this goal up the CSP's own order, so the daily scheme message is about it ("Raise ..." in the instruction)
//   lower  step this goal back, so the CSP is not pushed on it ("Lower ..." in the instruction)
//   none   a diagnosis with no message to send: it needs a person (a field visit, a payment check, a call), and the assessment says so
// The planner reads the sign from the words (reduce, lower, less => back; anything else => forward), so a raise must not contain those words anywhere, including
// in its evidence. A test holds every scenario to that.

const SCHEMES = { apy: 'APY', pmjjby: 'PMJJBY', pmsby: 'PMSBY', pmjdy: 'PMJDY' };
const SEV = { low: 0, medium: 1, high: 2 };
const LOWERING = /reduce|lower|de-?prioriti|less/i; // the planner's own test for "step back"

const schemeOf = (name) => { const m = /\b(apy|pmjjby|pmsby|pmjdy)\b/i.exec(String(name || '')); return m ? m[1].toLowerCase() : null; };
const addDays = calendar.addDays;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const isoDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

/**
 * The facts about one CSP, read once per review: how it has been transacting and selling in the last two weeks against the two before and against its own usual, how it
 * compares with the CSPs of its branch, whether messages can reach it and are, what its terminal, payments and RM calls say, and whether a campaign is asking it for something.
 * `cache` lets a run share what is the same for many CSPs (a branch's peers).
 */
function buildFacts(db, businessId, meId, { nowMs = Date.now(), cache = new Map() } = {}) {
  const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
  const me = db.prepare('SELECT external_ref, phone_e164, whatsapp_opt_in, email_opt_in FROM micro_entrepreneur WHERE id = ?').get(meId);
  if (!me) return { has_data: false };
  const code = me.external_ref;
  const asOf = cache.get(`asof|${businessId}`) || (() => { const d = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d; cache.set(`asof|${businessId}`, d); return d; })();
  if (!asOf) return { has_data: false, code };

  const from = addDays(asOf, -55);
  const rows = db.prepare('SELECT date, txn_count AS t, apy, pmjjby, pmsby, pmjdy FROM src_daily WHERE business_id = ? AND code = ? AND date BETWEEN ? AND ?').all(businessId, code, from, asOf);
  const by = new Map(rows.map((r) => [r.date, r]));
  const sum = (field, a, b) => rows.filter((r) => r.date >= a && r.date <= b).reduce((x, r) => x + (r[field] || 0), 0);
  const w1 = [addDays(asOf, -6), asOf]; const w2 = [addDays(asOf, -13), addDays(asOf, -7)]; const p14 = [addDays(asOf, -27), addDays(asOf, -14)];
  const w14 = [addDays(asOf, -13), asOf];
  const schemes = {};
  for (const k of Object.keys(SCHEMES)) {
    const daily = rows.filter((r) => r.date >= addDays(asOf, -27) && r.date <= asOf).map((r) => r[k] || 0);
    schemes[k] = { e14: sum(k, w14[0], w14[1]), p14: sum(k, p14[0], p14[1]), e7: sum(k, w1[0], w1[1]), prev7: sum(k, w2[0], w2[1]), best_day: Math.max(0, ...daily) };
  }
  const dataDays = rows.filter((r) => (r.t || 0) > 0).length;
  const lastTxn = rows.filter((r) => (r.t || 0) > 0).map((r) => r.date).sort().pop() || null;

  // quiet working days: days since the last transaction that were ordinary working days (Sundays, holidays and listed festivals are not the CSP's fault)
  const holidays = cache.get(`holidays|${businessId}`) || (() => { const h = safe(() => planner.loadHolidays(db, businessId), new Map()) || new Map(); cache.set(`holidays|${businessId}`, h); return h; })();
  const listed = new Set(safe(() => require('../../org/calendarContext').HOLIDAYS.map((h) => h.date), []));
  let quietWorking = 0; let quietCalendar = 0;
  for (let d = addDays(lastTxn || from, 1); d <= asOf; d = addDays(d, 1)) {
    if (calendar.dayStatus(d, holidays).working && !listed.has(d)) quietWorking += 1; else quietCalendar += 1;
  }

  // peers: the other CSPs of the same branch, over the same fortnight
  const branch = safe(() => db.prepare('SELECT branch_code FROM csp_branch WHERE external_ref = ?').get(code));
  let peers = { n: 0, median: {} };
  if (branch && branch.branch_code) {
    const key = `peers|${businessId}|${branch.branch_code}|${asOf}`;
    if (!cache.has(key)) {
      const pr = db.prepare(`SELECT d.code AS code, SUM(d.apy) AS apy, SUM(d.pmjjby) AS pmjjby, SUM(d.pmsby) AS pmsby, SUM(d.pmjdy) AS pmjdy FROM src_daily d JOIN csp_branch b ON b.external_ref = d.code
                              WHERE d.business_id = ? AND b.branch_code = ? AND d.date BETWEEN ? AND ? GROUP BY d.code`).all(businessId, branch.branch_code, w14[0], w14[1]);
      cache.set(key, pr);
    }
    const others = cache.get(key).filter((r) => r.code !== code);
    peers = { n: others.length, median: Object.fromEntries(Object.keys(SCHEMES).map((k) => [k, median(others.map((r) => r[k] || 0))])) };
  }

  // can a message reach it, and does it
  const sentStatuses = "('included_in_export', 'sent')";
  const reach = (() => {
    const c = db.prepare(`SELECT SUM(CASE WHEN status IN ${sentStatuses} THEN 1 ELSE 0 END) AS ok, SUM(CASE WHEN status = 'send_failed' THEN 1 ELSE 0 END) AS bad,
                                 SUM(CASE WHEN status IN ${sentStatuses} AND scheduled_for >= ? THEN 1 ELSE 0 END) AS ok7
                            FROM nudge WHERE micro_entrepreneur_id = ? AND scheduled_for BETWEEN ? AND ?`).get(addDays(asOf, -6), meId, w14[0], isoDate(nowMs));
    return { sent14: c.ok || 0, failed14: c.bad || 0, sent7: c.ok7 || 0, wa: Boolean(me.whatsapp_opt_in), email: Boolean(me.email_opt_in), phone: /\d{10}$/.test(String(me.phone_e164 || '')) };
  })();

  const sheet = safe(() => db.prepare('SELECT terminal_status, last_login_date FROM sheet_csp WHERE business_id = ? AND code = ?').get(businessId, code)) || {};
  // only the latest month SBI has posted: an old month's problem is not today's
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthNo = (l) => { const m = /^([A-Za-z]{3})-(\d{2})$/.exec(String(l || '')); return m ? (2000 + Number(m[2])) * 12 + MON.indexOf(m[1].toLowerCase()) : -1; };
  const latestPaid = cache.get(`paid|${businessId}`) || (() => { const ms = safe(() => db.prepare('SELECT DISTINCT month FROM src_bc_payment WHERE business_id = ?').all(businessId).map((r) => r.month), []) || []; const l = ms.sort((a, b) => monthNo(b) - monthNo(a))[0] || null; cache.set(`paid|${businessId}`, l || ''); return l || ''; })();
  const pay = latestPaid ? safe(() => db.prepare("SELECT pay_issue, month FROM src_bc_payment WHERE business_id = ? AND code = ? AND month = ? AND pay_issue IS NOT NULL AND TRIM(pay_issue) <> ''").get(businessId, code, latestPaid)) : null;
  const rm = Object.fromEntries((safe(() => db.prepare('SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND external_ref = ? AND plan_date >= ? GROUP BY status').all(businessId, code, addDays(asOf, -6))) || []).map((r) => [r.status, r.n]));
  const campaignFocus = safe(() => require('../../org/campaign').focusFor(db, businessId, code, { nowMs }));

  return {
    has_data: true, code, as_of: asOf, data_days: dataDays, last_txn: lastTxn, quiet_working_days: quietWorking, quiet_calendar_days: quietCalendar,
    txn_w1: sum('t', w1[0], w1[1]), txn_w2: sum('t', w2[0], w2[1]), txn_avg28: sum('t', addDays(asOf, -27), asOf) / 28,
    schemes, peers, reach, terminal: sheet.terminal_status || null, last_login: sheet.last_login_date || null,
    payment_issue: pay ? { issue: String(pay.issue || pay.pay_issue).trim(), month: pay.month } : null,
    rm: { promised: rm.promised || 0, unreachable: rm.unreachable || 0, done: rm.done || 0 },
    campaign_focus: campaignFocus,
  };
}

// ---- the scenarios, most urgent first -------------------------------------------------------------------------------------------------------------------------
// test(f, p) returns the evidence (a list of short sentences with the numbers) or null. p is the product: { scheme, name, pace_status, progress_pct, target, progress, days_left, sent_total, priority }.
const n = (v) => Math.round(v).toLocaleString('en-IN');
const label = (p) => p.name || (p.scheme ? SCHEMES[p.scheme] : 'this product');

const SCENARIOS = [
  {
    key: 'terminal_down', level: 'csp', title: 'Terminal is down', severity: 'high', effect: 'lower',
    means: 'The terminal is not active, so the CSP cannot transact whatever it is told. A message cannot fix hardware; a field visit can.',
    test: (f) => (f.terminal && f.terminal.trim().toLowerCase() !== 'active' ? [`The Calling Sheet says the terminal is ${f.terminal.trim().toLowerCase()}.`, ...(f.txn_w1 === 0 && f.txn_w2 === 0 ? ['No transactions in the last 14 days.'] : [])] : null),
    assess: () => 'The terminal is down, so this is a hardware problem, not a reminder problem. Needs a field visit.',
    instruction: () => 'Lower the priority of this goal for now: the terminal is down, so messages cannot help until it is fixed.',
    rationale: () => 'terminal inactive in the Calling Sheet',
  },
  {
    key: 'holiday_quiet', level: 'csp', title: 'Quiet only because of a holiday', severity: 'low', effect: 'none',
    means: 'The CSP has not transacted lately, but every day since its last transaction was a Sunday or a holiday. Nothing is wrong.',
    test: (f) => (f.has_data && f.txn_w1 === 0 && f.quiet_working_days === 0 && f.quiet_calendar_days >= 1 ? [`${f.quiet_calendar_days} day${f.quiet_calendar_days === 1 ? '' : 's'} since its last transaction, all Sundays or holidays.`] : null),
    assess: () => 'Quiet only because of a Sunday or holiday; no action needed.',
  },
  {
    key: 'quiet_not_working', level: 'csp', title: 'Has stopped transacting', severity: 'high', effect: 'raise',
    means: 'No transaction for five or more working days. SBI counts a CSP inactive after seven days, so this is the point to reach it.',
    test: (f) => (f.quiet_working_days >= 5 ? [`No transaction for ${f.quiet_working_days} working days${f.last_txn ? ` (last on ${f.last_txn})` : ''}.`, `${n(f.txn_w2)} transactions the week before that.`] : null),
    assess: (f) => `Has not transacted for ${f.quiet_working_days} working days. Needs a call before it counts as inactive.`,
    instruction: (f) => `Raise this goal to high priority: no transaction for ${f.quiet_working_days} working days, so reach this CSP today.`,
    rationale: (f) => `quiet ${f.quiet_working_days} working days`,
  },
  {
    key: 'unreachable_by_message', level: 'csp', title: 'Messages are not reaching it', severity: 'high', effect: 'lower',
    means: 'Most messages to this CSP fail, or it has not opted in to any channel, so more messages only add to the failure count. A phone call is the route.',
    test: (f) => {
      const total = f.reach.sent14 + f.reach.failed14;
      if (total >= 5 && f.reach.failed14 / total >= 0.6) return [`${f.reach.failed14} of ${total} messages in 14 days failed to send.`];
      if (!f.reach.wa && !f.reach.email) return ['Has not opted in to WhatsApp or email.'];
      if (!f.reach.phone) return ['No usable phone number on file.'];
      return null;
    },
    assess: (f) => 'Messages are not reaching this CSP, so more of them will not help. It needs a call.',
    instruction: () => 'Lower the priority of this goal: messages are not reaching this CSP, so a call is the only route.',
    rationale: (f) => 'delivery is failing or there is no opt-in',
  },
  {
    key: 'campaign_behind', title: 'Behind in the running campaign', severity: 'high', effect: 'raise',
    means: 'A campaign is asking this CSP for this scheme, and it is the scheme it is furthest short on.',
    test: (f, p) => (f.campaign_focus && p.scheme && f.campaign_focus.product === p.scheme ? [f.campaign_focus.text] : null),
    assess: (f, p) => `The running campaign asks for ${label(p)} and this is the scheme it is furthest short on.`,
    instruction: (f, p) => `Raise this goal to high priority: the running campaign is asking for ${label(p)}.`,
    rationale: () => 'campaign target is furthest short here',
  },
  {
    key: 'selling_stopped', title: 'Stopped selling this scheme', severity: 'high', effect: 'raise',
    means: 'It sold this scheme in the earlier fortnight and none in the last, while still transacting. Something changed for this scheme in particular.',
    test: (f, p) => {
      const s = p.scheme && f.schemes[p.scheme];
      return s && s.p14 >= 3 && s.e14 === 0 && f.txn_w1 + f.txn_w2 > 0 ? [`${s.p14} ${SCHEMES[p.scheme]} enrolments in the earlier 14 days, none in the last 14.`, `Still transacting: ${n(f.txn_w1 + f.txn_w2)} in the last 14 days.`] : null;
    },
    assess: (f, p) => `Was selling ${label(p)} and has stopped, while still transacting. Worth finding out why.`,
    instruction: (f, p) => `Raise this goal to high priority: ${label(p)} sales have stopped though the CSP is still transacting.`,
    rationale: (f, p) => `${f.schemes[p.scheme].p14} then none`,
  },
  {
    key: 'payment_trouble', level: 'csp', title: 'Commission payment problem', severity: 'medium', effect: 'none',
    means: 'SBI could not pay this CSP its commission last time. A CSP that is not being paid has little reason to work; a message will not change that.',
    test: (f) => (f.payment_issue ? [`Commission payment ${f.payment_issue.issue.toLowerCase()} in ${f.payment_issue.month}.`] : null),
    assess: (f) => `Its commission payment had a problem (${f.payment_issue.issue.toLowerCase()}). The RM should check it, not a message.`,
  },
  {
    key: 'rm_unreachable', level: 'csp', title: 'RM cannot reach it', severity: 'medium', effect: 'none',
    means: 'The RM tried and could not reach this CSP more than once this week. The number may be wrong or the CSP is avoiding calls.',
    test: (f) => (f.rm.unreachable >= 2 ? [`${f.rm.unreachable} calls marked not reachable this week.`] : null),
    assess: () => 'The RM could not reach this CSP twice this week. Check the number or visit.',
  },
  {
    key: 'close_to_target', title: 'One push from the target', severity: 'medium', effect: 'raise',
    means: 'A handful of enrolments from the monthly target with time still left. The cheapest gain there is.',
    test: (f, p) => {
      if (!p.target || p.pace_status === 'achieved') return null;
      const left = p.target - p.progress;
      return left > 0 && left <= Math.max(2, Math.ceil(0.15 * p.target)) && (p.days_left ?? 0) >= 2 ? [`${left} short of ${p.target} with ${p.days_left} days left.`] : null;
    },
    assess: (f, p) => `Only ${p.target - p.progress} short of the ${label(p)} target with ${p.days_left} days left. One push closes it.`,
    instruction: (f, p) => `Raise this goal to high priority: only ${p.target - p.progress} to go on ${label(p)}.`,
    rationale: (f, p) => `${p.target - p.progress} short with ${p.days_left} days left`,
  },
  {
    key: 'peer_gap', title: 'Far behind its branch', severity: 'medium', effect: 'raise',
    means: 'CSPs in the same branch are selling this scheme and this one is not. It can be done where this CSP works.',
    test: (f, p) => {
      const s = p.scheme && f.schemes[p.scheme]; const m = p.scheme && f.peers.median[p.scheme];
      return s && f.peers.n >= 3 && m >= 3 && s.e14 < 0.4 * m ? [`Sold ${s.e14} ${SCHEMES[p.scheme]} in 14 days; the median of the ${f.peers.n} other CSPs in its branch sold ${m}.`] : null;
    },
    assess: (f, p) => `Sold ${f.schemes[p.scheme].e14} ${label(p)} in 14 days against ${f.peers.median[p.scheme]} for its branch. Others near it are managing.`,
    instruction: (f, p) => `Raise this goal to high priority: its branch is selling ${label(p)} and this CSP is not.`,
    rationale: (f, p) => `${f.schemes[p.scheme].e14} against a branch median of ${f.peers.median[p.scheme]}`,
  },
  {
    key: 'active_no_schemes', level: 'csp', title: 'Busy, but sells no scheme', severity: 'medium', effect: 'raise',
    means: 'It is transacting normally and has sold none of the four schemes in two weeks. It is working; it is not offering them.',
    test: (f) => {
      const total = Object.values(f.schemes).reduce((a, s) => a + s.e14, 0);
      return f.txn_w1 + f.txn_w2 >= 40 && total === 0 ? [`${n(f.txn_w1 + f.txn_w2)} transactions in 14 days and no scheme enrolment.`] : null;
    },
    assess: (f) => `Busy (${n(f.txn_w1 + f.txn_w2)} transactions in 14 days) but has sold no scheme. It needs to be asked to offer them.`,
    instruction: (f, p) => `Raise this goal to high priority: a busy CSP that has not offered ${label(p)} or any scheme in two weeks.`,
    rationale: () => 'busy but sells no scheme',
  },
  {
    key: 'target_out_of_reach', title: 'Target is out of reach', severity: 'medium', effect: 'lower',
    means: 'What is still needed each day is several times the best day this CSP has had. Pushing on it wastes the CSP\'s attention; a nearer scheme is the better ask.',
    test: (f, p) => {
      if (!p.scheme || !p.target || p.pace_status === 'achieved' || !p.days_left) return null;
      const left = p.target - p.progress; const best = Math.max(1, f.schemes[p.scheme].best_day);
      const need = left / p.days_left;
      return left >= 5 && need > 3 * best ? [`Needs ${need.toFixed(1)} a day for ${p.days_left} days; its best day in four weeks was ${best}.`, `${left} still to go on a target of ${p.target}.`] : null;
    },
    assess: (f, p) => `${label(p)} needs far more a day than this CSP has ever managed. Better to push a scheme it can reach.`,
    instruction: (f, p) => `Lower the priority of this goal: ${label(p)} is out of reach this month, so push a nearer scheme.`,
    rationale: () => 'needed rate is several times its best day',
  },
  {
    key: 'message_fatigue', level: 'csp', title: 'Messaged a lot, nothing moves', severity: 'medium', effect: 'lower',
    means: 'Ten or more messages in a week and no more enrolments than before. More of the same is not working.',
    test: (f, p) => {
      const s = p.scheme && f.schemes[p.scheme];
      const e7 = Object.values(f.schemes).reduce((a, x) => a + x.e7, 0); const prev = Object.values(f.schemes).reduce((a, x) => a + x.prev7, 0);
      return f.reach.sent7 >= 10 && e7 <= prev && p.pace_status !== 'achieved' && s ? [`${f.reach.sent7} messages in 7 days; ${e7} enrolments, against ${prev} the week before.`] : null;
    },
    assess: (f) => `Sent ${f.reach.sent7} messages in a week and enrolments did not rise. More messages will not help.`,
    instruction: () => 'Lower the priority of this goal: many messages this week and no movement, so ease off.',
    rationale: (f) => `${f.reach.sent7} messages in 7 days with no rise`,
  },
  {
    key: 'rm_promised', level: 'csp', title: 'RM holds a promise', severity: 'low', effect: 'lower',
    means: 'The RM spoke to the CSP this week and has a promise to follow up. A message on top would be noise.',
    test: (f) => (f.rm.promised >= 1 ? [`${f.rm.promised} RM call${f.rm.promised === 1 ? '' : 's'} this week ended with a promise.`] : null),
    assess: () => 'The RM has a promise from this CSP this week; the RM follows up.',
    instruction: () => 'Lower the priority of this goal for now: the RM holds a promise from this CSP and follows up.',
    rationale: () => 'RM promise this week',
  },
  {
    key: 'strong_ahead', title: 'Ahead of pace', severity: 'low', effect: 'lower',
    means: 'Ahead of where it needs to be this month. Reminders now only get in the way.',
    test: (f, p) => (p.scheme && p.pace_status !== 'achieved' && p.target && p.days_left !== null && p.period_days ? (() => { const elapsed = 1 - p.days_left / p.period_days; const done = p.progress / p.target; return done >= 0.5 && done >= elapsed + 0.25 ? [`${Math.round(done * 100)}% done at ${Math.round(elapsed * 100)}% of the month.`] : null; })() : null),
    assess: (f, p) => `Well ahead of pace on ${label(p)}; let it work.`,
    instruction: (f, p) => `Lower the priority of this goal: ahead of pace on ${label(p)}, so fewer reminders.`,
    rationale: () => 'ahead of pace',
  },
  {
    key: 'dip_recovering', level: 'csp', title: 'A dip, not a stop', severity: 'low', effect: 'none',
    means: 'Down by a third or more on its own usual this week, but still working. Dips like this usually recover without help.',
    test: (f) => (f.txn_w1 > 0 && f.txn_avg28 >= 5 && f.txn_w1 < 0.65 * f.txn_avg28 * 7 ? [`${n(f.txn_w1)} transactions this week against about ${n(f.txn_avg28 * 7)} usually.`] : null),
    assess: () => 'A dip against its usual week, but it is still working. Watch it.',
  },
  {
    key: 'new_partner', level: 'csp', title: 'Too new to judge', severity: 'low', effect: 'none',
    means: 'Less than two weeks of transactions on record. Anything said about its pace would be a guess.',
    test: (f) => (f.data_days < 10 ? [`Only ${f.data_days} days with transactions on record.`] : null),
    assess: () => 'Too new to judge: not enough days on record yet.',
  },
  {
    key: 'behind_pace', title: 'Behind the month\'s pace', severity: 'medium', effect: 'raise',
    means: 'None of the specific situations apply, and this goal is behind where it needs to be. The plain case: push it.',
    test: (f, p) => (p.pace_status === 'at_risk' || p.pace_status === 'missed' ? [`${p.progress_pct}% of target${p.days_left !== null ? ` with ${p.days_left} days left` : ''}.`] : null),
    assess: (f, p) => `Behind pace on ${label(p)}: ${p.progress_pct}% of target${p.days_left !== null ? ` with ${p.days_left} days left` : ''}.`,
    instruction: (f, p) => `Raise this goal to high priority: behind pace on ${label(p)}.`,
    rationale: (f, p) => `${p.progress_pct}% of target`,
  },
  {
    key: 'on_track', title: 'On track', severity: 'low', effect: 'none',
    means: 'Nothing to change.',
    test: (f, p) => (p.pace_status === 'on_track' || p.pace_status === 'achieved' ? [`${p.progress_pct}% of target.`] : null),
    assess: (f, p) => (p.pace_status === 'achieved' ? 'Target reached.' : `On track at ${p.progress_pct}% of target.`),
  },
];

// A diagnosis that makes another meaningless is dropped: a CSP whose terminal is down is not "quiet", one that cannot be messaged is not "fatigued".
const DROPS = {
  terminal_down: ['quiet_not_working', 'selling_stopped', 'active_no_schemes', 'peer_gap', 'holiday_quiet', 'message_fatigue', 'behind_pace'],
  unreachable_by_message: ['message_fatigue'],
  holiday_quiet: ['dip_recovering'],
};

/** Every scenario that applies to this product, most urgent first, each with its evidence. */
function candidates(facts, product) {
  const out = [];
  // a situation about the CSP as a whole is reported once, on its anchor product, not again for every goal it has
  const anchor = !facts.anchor_goal_id || !product.goal_id || product.goal_id === facts.anchor_goal_id;
  for (const s of SCENARIOS) {
    if (s.level === 'csp' && !anchor) continue;
    let ev = null;
    try { ev = s.test(facts, product); } catch { ev = null; }
    if (ev && ev.length) out.push({ s, evidence: ev });
  }
  const dropped = new Set(out.flatMap((c) => DROPS[c.s.key] || []));
  return out.filter((c) => !dropped.has(c.s.key)).sort((a, b) => SEV[b.s.severity] - SEV[a.s.severity]);
}

const cut = (t, max) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

/**
 * The diagnosis of one product: the most urgent scenario that applies, what to do about it (or that nobody can do it with a message), and the evidence. The text is kept inside
 * the limits the planner's validator enforces.
 */
function diagnose(facts, product) {
  const list = candidates(facts, product);
  const top = list[0];
  if (!top) return null;
  const { s, evidence } = top;
  // the recommendation comes from the most urgent scenario that asks for one, so a situation that needs a person does not hide a push that can be made
  const asking = list.find((c) => c.s.effect !== 'none' && SEV[c.s.severity] >= SEV[top.s.severity]) || (top.s.effect !== 'none' ? top : null);
  const rec = asking
    ? { directive_type: 'priority_change', instruction: cut(asking.s.instruction(facts, product), 230), rationale: cut(asking.s.rationale(facts, product), 230), scenario: asking.s.key }
    : null;
  return {
    scenario: s.key, title: s.title, severity: s.severity, effect: s.effect,
    assessment: cut(s.assess(facts, product), 235), evidence: evidence.slice(0, 4).map((e) => cut(e, 120)), also: list.slice(1, 4).map((c) => c.s.key),
    recommendation: rec,
  };
}

module.exports = { buildFacts, diagnose, candidates, SCENARIOS, SCHEMES, schemeOf, LOWERING, SEV, daysBetween };
