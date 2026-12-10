'use strict';

const crypto = require('node:crypto');

// What SBI's Financial Inclusion Department has told the BCs, kept as dated, structured facts, and how it reaches the agents.
//
//   Sources  the approved minutes of the National BC Review of 29 Sep 2026 (issued 7 Oct) and the notice of the monthly BC grading
//            under EASE 9.0 (15 Oct, effective 1 Oct, first grading on 31 Oct data).
//   Feed     each topic is saved once as context at the top agent (the SBI CO) and passed down every agent below it, like anything an
//            operator tells an agent (org/instructions.js#passDown), so a branch agent and a CSP's own agent hold it too. Scheme topics also
//            reach the product agents under each CSP (org/productAgents.js).
//   Effect   the plan reads it. The RM plan follows SBI's inactivity rule and carries the nominee campaign and the scorecard weight of each
//            scheme; the focus planner weighs schemes by scorecard marks; the watchdog warns when the inactive share passes SBI's limit.
//
// Everything here comes from the two documents. Where the documents are silent (the scoring matrix, Annexure I, was not attached) nothing
// is invented: the scorecard is listed with its marks, and what TARA cannot measure says so. Every SBI effect on a plan is off until the
// feed has run for the business, so a business without these directives plans exactly as before.

const SOURCES = {
  review: {
    id: 'review-2026-09-29', title: 'SBI National BC Review, Aug-Sep 2026 (approved minutes of 29 Sep, issued 7 Oct)',
    kind: 'email', issued: '7 Oct 2026', from: 'SBI Financial Inclusion Department, forwarded by Abhishek Sinha on 9 Oct 2026 with the note "This has to be given to TARA"',
    says: [
      'CSPs inactive for more than 7 days are followed up first; BCs must keep inactive CSPs under 5% every month.',
      'A new incentive for updating nominees in BSBD accounts, 2 to 31 Oct 2026 (the minutes read "20 per nomination").',
      'Every CSP visited every month through the Visit App, 95% coverage; passbook printer deadlines; M-ATM, nil-income and settlement-account targets.',
      'Where Eko stood on 27 Sep: red on PMJJBY, PMSBY and APY, green on PMJDY; 7.28% of CSPs inactive.',
    ],
  },
  ease9: {
    id: 'ease9-2026-10-15', title: 'SBI Monthly Grading of Corporate BCs under EASE 9.0 (effective 1 Oct 2026, first grading on 31 Oct data)',
    kind: 'email', issued: '15 Oct 2026', from: 'SBI Financial Inclusion Department, forwarded by Abhishek Sinha on 15 Oct 2026 with the note "Share this mail with the Corporate Agent"',
    says: [
      'Every Corporate BC is graded each month out of 100: 50 for business, 50 for operations and compliance, up to 5 off for C/D-rated or blacklisted CSPs.',
      'Platinum 80 and above, Gold 65, Silver 50, below 50 is Not Qualified.',
      'The four schemes are worth 34 marks: APY 11, PMJJBY 9, PMSBY 9, PMJDY 5.',
      'The scoring matrix (Annexure I) was not attached, so marks are not worked out.',
    ],
  },
};

const IST_OFFSET_MS = 5.5 * 3600e3;
const DAY_MS = 24 * 3600e3;
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SCHEMES = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];
const SCHEME_NAMES = { pmjjby: 'PMJJBY', pmsby: 'PMSBY', apy: 'APY', pmjdy: 'PMJDY' };
const MIN_FEED_INTERVAL_MS = 6 * 3600e3;

const RULES = {
  inactive: { after_days: 7, max_pct: 5 },
  nominee: { from: '2026-10-02', to: '2026-10-31', incentive_inr: 20, target_pct: 90, pending_accounts_crore: 6.9 },
  visits: { min_coverage_pct: 95, by_day_of_month: 25 },
  micro_atm_inactive_max_pct: 10,
  nil_income_max_pct: 3,
  passbook_printers: [
    { avg_balance_over: 10000, by: '30 Nov 2026' },
    { avg_balance_over: 5000, by: '31 Jan 2027' },
    { rest: true, by: '31 Mar 2027' },
  ],
  settlement_account_per_csps: 1000,
  rekyc_queues_per_csp_per_day: 2,
};

// Where Eko stood in the review (data as on 27-28 Sep; the printer figure is as on 31 Aug, income as for Aug).
const STANDING = {
  as_of: '27 Sep 2026',
  schemes: {
    pmjjby: { pct: 24.6, zone: 'red', budget: 14412, mtd: 3191 },
    pmsby: { pct: 29.8, zone: 'red', budget: 19397, mtd: 5198 },
    apy: { pct: 32.1, zone: 'red', budget: 3999, mtd: 1156 },
    pmjdy: { pct: 141.0, zone: 'green', budget: 3811, mtd: 4836 },
  },
  inactive: { csps: 536, d31_90: 9, over_90: 30, total: 39, pct: 7.28 },
  micro_atm: { csps: 536, nil: 295, enabled: 241, inactive_30d: 66, inactive_pct: 27 },
  visits: { active: 487, done: 327, pending: 160, pending_pct: 32.85, as_of: '28 Sep 2026' },
  passbook: { csps: 533, with_printer: 144, pct: 27.02, as_of: '31 Aug 2026' },
  income: { csps: 533, nil: 25, nil_pct: 5, avg_commission_inr: 16217.21, month: 'Aug 2026' },
  pending_feeding: { agreement: 28, police_verification: 36 },
  lakshya: { target_cr: 42, growth_cr: 16.81, pct: 40 },
};

// The EASE 9.0 scorecard. `tara` says whether TARA holds the data to measure it: yes, partly, no.
const SCORECARD = {
  total: 100,
  effective: '2026-10-01',
  first_grading: '2026-10-31',
  annexure_pending: true,
  grades: [{ name: 'Platinum', min: 80 }, { name: 'Gold', min: 65 }, { name: 'Silver', min: 50 }, { name: 'Not Qualified', min: 0 }],
  params: [
    { key: 'pmjjby_budget', group: 'business', name: 'PMJJBY, YTD budget achievement', marks: 6, scheme: 'pmjjby', tara: 'partly', how: 'monthly actuals against targets; SBI judges against its own YTD budget' },
    { key: 'pmjjby_coverage', group: 'business', name: 'PMJJBY, coverage', marks: 3, scheme: 'pmjjby', tara: 'partly', how: 'CSPs with at least one enrolment; the exact definition is in the missing annexure' },
    { key: 'pmsby_budget', group: 'business', name: 'PMSBY, YTD budget achievement', marks: 6, scheme: 'pmsby', tara: 'partly', how: 'monthly actuals against targets; SBI judges against its own YTD budget' },
    { key: 'pmsby_coverage', group: 'business', name: 'PMSBY, coverage', marks: 3, scheme: 'pmsby', tara: 'partly', how: 'CSPs with at least one enrolment; the exact definition is in the missing annexure' },
    { key: 'apy_budget', group: 'business', name: 'APY, YTD budget achievement', marks: 6, scheme: 'apy', tara: 'partly', how: 'monthly actuals against targets; SBI judges against its own YTD budget' },
    { key: 'apy_persistency', group: 'business', name: 'APY, persistency', marks: 5, scheme: 'apy', tara: 'no', how: 'TARA does not hold APY account continuation data' },
    { key: 'pmjdy_accounts', group: 'business', name: 'PMJDY, account opening (YTD)', marks: 5, scheme: 'pmjdy', tara: 'partly', how: 'monthly PMJDY actuals' },
    { key: 'asset_leads', group: 'business', name: 'Asset leads sourced by CSPs', marks: 5, tara: 'no', how: 'no data in TARA' },
    { key: 'mudra', group: 'business', name: 'Mudra, leads and sanctions', marks: 5, tara: 'no', how: 'no data in TARA' },
    { key: 'deposits', group: 'business', name: 'Deposit growth, BC channel', marks: 6, tara: 'no', how: 'no deposit balance data in TARA' },
    { key: 'activation', group: 'operational', name: 'CSP activation in the month', marks: 10, tara: 'yes', how: 'real activity per CSP (the E.Y.E.S data)' },
    { key: 'visits', group: 'operational', name: 'CSP visits by BC officials', marks: 10, tara: 'no', how: 'visits are recorded in SBI\'s Visit App, not in TARA' },
    { key: 'commission_share', group: 'operational', name: 'CSPs earning over 70% of average commission', marks: 10, tara: 'partly', how: 'commission per CSP is known; SBI\'s exact average is in the missing annexure' },
    { key: 'passbook_printers', group: 'operational', name: 'Working passbook printers', marks: 10, tara: 'no', how: 'no printer status in TARA' },
    { key: 'micro_atm', group: 'operational', name: 'Active M-ATMs', marks: 10, tara: 'partly', how: 'M-ATM transaction counts per month' },
  ],
  negative: [
    { key: 'cd_rated', name: 'C/D-rated CSPs (I&A audit)', rule: '1-2 CSPs: -1; 3 or more: -2', max: -2, tara: 'no' },
    { key: 'blacklisted', name: 'Blacklisted CSPs', rule: '1 CSP: -2; 2 or more: -3', max: -3, tara: 'no' },
  ],
};

const schemeMarks = (scheme) => SCORECARD.params.filter((p) => p.scheme === scheme).reduce((s, p) => s + p.marks, 0);

/** Marks still to be won on a scheme: what it is worth, times how far Eko was from SBI's green line (90%) in the review. */
function marksAtStake(scheme) {
  const s = STANDING.schemes[scheme];
  const shortfall = s ? Math.max(0, 1 - s.pct / 100) : 1;
  return schemeMarks(scheme) * shortfall;
}

/** A factor between 0.5 and 1 per scheme for the focus planner: the scheme with the most marks left to win counts in full. */
function weightFactors() {
  const at = Object.fromEntries(SCHEMES.map((s) => [s, marksAtStake(s)]));
  const max = Math.max(...Object.values(at));
  return Object.fromEntries(SCHEMES.map((s) => [s, max > 0 ? Math.round((0.5 + 0.5 * (at[s] / max)) * 1000) / 1000 : 1]));
}

const istDate = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const endOfDayMs = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`) - IST_OFFSET_MS + DAY_MS - 1;
const itemId = (businessId, topic) => `sbi:${businessId}:${topic}`;
const prettyDate = (iso) => { const [y, m, d] = iso.split('-'); return `${Number(d)} ${MONTH_ABBR[Number(m) - 1]} ${y}`; };

function nomineeWindow(nowMs) {
  const today = istDate(nowMs);
  const n = RULES.nominee;
  const active = today >= n.from && today <= n.to;
  return { active, days_left: active ? daysBetween(today, n.to) : 0, until: n.to, until_label: prettyDate(n.to), incentive_inr: n.incentive_inr, target_pct: n.target_pct };
}

/**
 * How many active CSPs have had no transaction, and for how long, by SBI's own definition: days since the last day with a transaction in SBI's daily
 * report (src_daily). This is not the E.Y.E.S measure (any goal moving, logins included), which showed 11 CSPs inactive over 30 days on 26 Oct where
 * SBI's definition shows 56. `lastBy` maps each CSP code to the date of its last transaction, or null when there is none in the data at all (SBI's daily data
 * starts at `window_start`). When the daily data is more than three days old nothing is judged, so a late sync can never flag every CSP.
 */
function liveInactivity(db, businessId, nowMs = Date.now()) {
  const today = istDate(nowMs);
  const out = { total: 0, over7: 0, over30: 0, over90: 0, never: 0, new_csps: 0, pct30: 0, lastBy: new Map(), window_start: null, data_through: null, stale: false, as_of: today };
  let range;
  try { range = db.prepare('SELECT MIN(date) AS lo, MAX(date) AS hi FROM src_daily WHERE business_id = ?').get(businessId); } catch { return out; }
  if (!range || !range.lo) return out;
  out.window_start = range.lo;
  out.data_through = range.hi;
  if (daysBetween(range.hi, today) > 3) { out.stale = true; return out; }
  const rows = db.prepare(`SELECT o.csp_code AS code, (SELECT MAX(d.date) FROM src_daily d WHERE d.business_id = o.business_id AND d.code = o.csp_code AND d.txn_count > 0) AS last_txn,
                                   (SELECT MIN(d.date) FROM src_daily d WHERE d.business_id = o.business_id AND d.code = o.csp_code) AS first_seen
                             FROM csp_org o JOIN micro_entrepreneur m ON m.id = o.micro_entrepreneur_id
                            WHERE o.business_id = ? AND m.status = 'active' AND m.deleted_at IS NULL`).all(businessId);
  out.new_csps = 0;
  for (const r of rows) {
    // A CSP that joined less than 30 days ago (first in SBI's daily report then) cannot have been inactive for 30 days: it is new, not inactive, and is not counted
    // either way (7 Dec 2026: five CSPs that joined on 26 Nov were counted as "no transaction for over 30 days", which put the share at 11.25% instead of 10.47%).
    if (r.first_seen && r.first_seen > range.lo && daysBetween(r.first_seen, today) <= 30) { out.new_csps += 1; continue; } // left out of lastBy too, so the RM plan does not call it "inactive since June"
    out.lastBy.set(r.code, r.last_txn || null);
    out.total += 1;
    // no transaction at all: measured from the day it first appears in the report (or where the report starts)
    const since = r.last_txn || r.first_seen || range.lo;
    if (!r.last_txn) out.never += 1;
    const d = daysBetween(since, today);
    if (d > 7) out.over7 += 1;
    if (d > 30) out.over30 += 1;
    if (d > 90) out.over90 += 1;
  }
  out.pct30 = out.total ? Math.round((out.over30 / out.total) * 10000) / 100 : 0;
  return out;
}

/** TARA's own targets for this month, summed over the business, to set beside SBI's budgets. */
function taraTargets(db, businessId, nowMs) {
  try {
    const d = new Date(nowMs + IST_OFFSET_MS);
    const month = `${MONTH_ABBR[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`;
    const r = db.prepare('SELECT SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(apy) AS apy, SUM(pmjdy) AS pmjdy FROM src_month_target WHERE business_id = ? AND month = ?').get(businessId, month);
    return r && r.pmjjby !== null ? r : null;
  } catch { return null; }
}

const num = (n) => Number(n).toLocaleString('en-IN');

function buildTopics(db, businessId, nowMs, live) {
  const S = STANDING;
  const topics = [];
  const inactiveNow = live && live.total ? `Now, by the same definition (days since the last transaction in SBI's daily report, data to ${live.data_through}): ${live.over30} of ${live.total} active CSPs (${live.pct30}%) have had no transaction for over 30 days, ${live.over7} for over 7 days.` : '';
  topics.push({
    key: 'inactive', source: SOURCES.review, because: 'SBI wants inactive CSPs followed up first and kept under 5%',
    text: `SBI rule: a CSP inactive for more than ${RULES.inactive.after_days} days is followed up first, and BCs must keep inactive CSPs under ${RULES.inactive.max_pct}% every month, aiming for 100% active. At Eko on 27 Sep: ${S.inactive.total} of ${S.inactive.csps} (${S.inactive.pct}%) inactive over 30 days, ${S.inactive.over_90} of them over 90 days. ${inactiveNow}`.trim(),
    extra: { max_pct: RULES.inactive.max_pct, after_days: RULES.inactive.after_days, standing: S.inactive, live: live && live.total ? { total: live.total, over7: live.over7, over30: live.over30, over90: live.over90, never: live.never, pct30: live.pct30, data_through: live.data_through, as_of: live.as_of } : null },
  });
  const nm = nomineeWindow(nowMs);
  topics.push({
    key: 'nominee', source: SOURCES.review, because: 'SBI campaign: Rs 20 for every nominee updated in a BSBD account', until: endOfDayMs(RULES.nominee.to),
    text: `SBI campaign, 2 to 31 Oct 2026 (the DFS Special Campaign on pendency): Rs ${RULES.nominee.incentive_inr} for every nominee updated in a BSBD account. About ${RULES.nominee.pending_accounts_crore} crore BSBD accounts are pending nomination. SBI wants ${RULES.nominee.target_pct}% of nomination uploads done by 31 Oct.`,
    extra: { ...RULES.nominee, window: nm },
  });
  topics.push({
    key: 'scorecard', source: SOURCES.ease9, because: 'every Corporate BC is graded monthly out of 100',
    text: `SBI grades all 60 Corporate BCs every month out of 100: 50 marks for business and 50 for operations and compliance, with up to 5 marks off for C/D-rated or blacklisted CSPs. Platinum is 80 and above, Gold 65, Silver 50, below 50 is Not Qualified (corrective action). Effective 1 Oct; the first grading is on 31 Oct data. The scoring matrix (Annexure I) has not been received, so marks are not worked out here.`,
    extra: { total: SCORECARD.total, grades: SCORECARD.grades, first_grading: SCORECARD.first_grading, annexure_pending: true },
  });
  const tara = taraTargets(db, businessId, nowMs);
  for (const scheme of SCHEMES) {
    const s = S.schemes[scheme];
    const parts = SCORECARD.params.filter((p) => p.scheme === scheme).map((p) => `${p.name.replace(`${SCHEME_NAMES[scheme]}, `, '')} ${p.marks}`).join(', ');
    let compare = '';
    if (tara && tara[scheme] > 0) {
      const ratio = s.budget / tara[scheme];
      compare = ratio >= 1.25
        ? ` SBI's September budget for Eko was ${num(s.budget)}; TARA's goals for this month add up to ${num(tara[scheme])}, about ${ratio.toFixed(1)} times lower, so meeting TARA's goals alone will not turn SBI's score green.`
        : ` SBI's September budget for Eko was ${num(s.budget)}; TARA's goals add up to ${num(tara[scheme])}, close to it.`;
    }
    topics.push({
      key: `scheme:${scheme}`, source: SOURCES.ease9, products: [scheme], because: `${SCHEME_NAMES[scheme]} is worth ${schemeMarks(scheme)} marks on SBI's BC scorecard`,
      text: `${SCHEME_NAMES[scheme]} is worth ${schemeMarks(scheme)} marks on SBI's BC scorecard (${parts}). On ${S.as_of} Eko was at ${s.pct}% of its prorata SBI budget (${s.zone}; green is 90%).${compare}`,
      extra: { scheme, marks: schemeMarks(scheme), marks_at_stake: Math.round(marksAtStake(scheme) * 100) / 100, standing: s, tara_target_this_month: tara ? tara[scheme] : null },
    });
  }
  topics.push({
    key: 'visits', source: SOURCES.review, because: 'SBI wants every CSP visited every month, 95% coverage, by the 25th',
    text: `SBI wants every CSP visited every month through its geo-fenced Visit App, at least ${RULES.visits.min_coverage_pct}% coverage, with visits finished by the ${RULES.visits.by_day_of_month}th (10 scorecard marks). It asks for meaningful visits because of recent CSP frauds. Eko on ${S.visits.as_of}: ${S.visits.done} of ${S.visits.active} done, ${S.visits.pending} pending (${S.visits.pending_pct}%).`,
    extra: { ...RULES.visits, standing: S.visits },
  });
  topics.push({
    key: 'operations', source: SOURCES.review, because: 'SBI operating targets for M-ATM, income, passbook printers and settlement',
    text: `SBI operating targets: inactive M-ATMs at ${RULES.micro_atm_inactive_max_pct}% or less (Eko ${S.micro_atm.inactive_pct}%); CSPs with nil income at ${RULES.nil_income_max_pct}% or less (Eko ${S.income.nil_pct}% in ${S.income.month}); every CSP to have a passbook printer, CSPs with average balance over Rs 10,000 by 30 Nov 2026, over Rs 5,000 by 31 Jan 2027, the rest by 31 Mar 2027 (Eko ${S.passbook.pct}% have one); an extra settlement account for every ${num(RULES.settlement_account_per_csps)} CSPs; at least ${RULES.rekyc_queues_per_csp_per_day} re-KYC queues per CSP per day; keep inoperative PMJDY accounts active.`,
    extra: { ...RULES, standing: { micro_atm: S.micro_atm, income: S.income, passbook: S.passbook, pending_feeding: S.pending_feeding } },
  });
  return topics;
}

const LEVEL_WORDS = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State' };

/**
 * The RMs and DCs are Eko's own field chain: they do not sit under a circle or the SBI CO, so passing a topic down from the top agent never reaches them,
 * and they are the ones who act on it. Each chain that has no parent receives the topic straight from the top agent, and passes it to the agents below it.
 */
function passToOtherChains(db, { businessId, contextId, topId, nowMs }) {
  const put = db.prepare('INSERT OR IGNORE INTO agent_input (id, business_id, context_item_id, node_id, received_from_node_id, depth, csp_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const roots = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND parent_id IS NULL AND id <> ? AND status <> 'retired'").all(businessId, topId);
  let written = 0;
  for (const root of roots) {
    const rows = db.prepare(`SELECT x.id, x.level, x.parent_id, x.csp_count, p.depth FROM org_path p JOIN org_node x ON x.id = p.node_id
                              WHERE p.ancestor_id = ? AND p.business_id = ? AND x.status <> 'retired' ORDER BY p.depth`).all(root.id, businessId);
    for (const r of rows) {
      const first = r.depth === 0;
      const n = r.csp_count || 0;
      const note = first
        ? `Received straight from the SBI CO agent: this chain does not sit under a circle. Applies to the ${n} CSP${n === 1 ? '' : 's'} under this ${LEVEL_WORDS[r.level] || r.level}.`
        : `Received from the agent above. Applies to the ${n} CSP${n === 1 ? '' : 's'} under this ${LEVEL_WORDS[r.level] || r.level}.`;
      put.run(crypto.randomUUID(), businessId, contextId, r.id, first ? topId : r.parent_id, r.depth + 1, n, note, nowMs);
      written += 1;
    }
  }
  return written;
}

/**
 * Saves every topic as context at the top agent of the business and passes it down every agent below. One item per topic with a fixed id,
 * refreshed in place, so it never piles up. Skipped when it was fed within the last six hours unless `force` is set. Never throws on an
 * empty hierarchy.
 */
function feed(db, businessId, { nowMs = Date.now(), force = false } = {}) {
  const top = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'co' AND status <> 'retired' LIMIT 1").get(businessId);
  if (!top) return { items: 0, skipped: 'no top agent' };
  const last = db.prepare('SELECT created_at FROM context_item WHERE id = ?').get(itemId(businessId, 'scorecard'));
  if (!force && last && nowMs - last.created_at < MIN_FEED_INTERVAL_MS) return { items: 0, skipped: 'fed recently' };

  const live = liveInactivity(db, businessId, nowMs);
  const topics = buildTopics(db, businessId, nowMs, live);
  const upsert = db.prepare(`INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, created_by, created_at)
                             VALUES (?, ?, ?, NULL, 'sbi', 'sbi_directive', ?, 'normal', ?, ?, 'sbi', ?)
                             ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, valid_until = excluded.valid_until, created_at = excluded.created_at`);
  const { passDown } = require('./instructions');
  db.exec('SAVEPOINT sbi_feed');
  try {
    for (const t of topics) {
      const id = itemId(businessId, t.key);
      const payload = { topic: t.key, text: t.text, because: t.because, source: t.source.title, source_id: t.source.id, products: t.products || null, ...t.extra };
      upsert.run(id, businessId, top.id, JSON.stringify(payload), nowMs, t.until || null, nowMs);
      passDown(db, { businessId, contextId: id, nodeId: top.id, nowMs });
      passToOtherChains(db, { businessId, contextId: id, topId: top.id, nowMs });
    }
    db.exec('RELEASE sbi_feed');
  } catch (e) {
    db.exec('ROLLBACK TO sbi_feed; RELEASE sbi_feed');
    throw e;
  }
  return { items: topics.length, over30: live.over30, total: live.total, stale: live.stale };
}

/** What the plan reads. `fed` is false until the feed has run for the business, and then nothing here changes any plan. */
function rules(db, businessId, nowMs = Date.now()) {
  const row = db.prepare('SELECT 1 FROM context_item WHERE id = ?').get(itemId(businessId, 'scorecard'));
  const marks = Object.fromEntries(SCHEMES.map((s) => [s, schemeMarks(s)]));
  return {
    fed: Boolean(row),
    inactive_after_days: RULES.inactive.after_days,
    inactive_max_pct: RULES.inactive.max_pct,
    nominee: nomineeWindow(nowMs),
    marks,
    weights: weightFactors(),
  };
}

/** The scheme weights for the focus planner, or null when the directives have not been fed (then the pick is unchanged). */
function schemeWeights(db, businessId, nowMs = Date.now()) {
  const r = rules(db, businessId, nowMs);
  return r.fed ? r.weights : null;
}

/** The scorecard as a table: every parameter with its marks, whether TARA can measure it, and what is known now. */
function scorecard(db, businessId, nowMs = Date.now()) {
  const live = liveInactivity(db, businessId, nowMs);
  const tara = taraTargets(db, businessId, nowMs);
  const measurable = SCORECARD.params.filter((p) => p.tara !== 'no').reduce((s, p) => s + p.marks, 0);
  return {
    sources: SOURCES,
    total: SCORECARD.total,
    effective: SCORECARD.effective,
    first_grading: SCORECARD.first_grading,
    annexure_pending: SCORECARD.annexure_pending,
    grades: SCORECARD.grades,
    params: SCORECARD.params,
    negative: SCORECARD.negative,
    marks_tara_can_measure: measurable,
    marks_tara_cannot_measure: SCORECARD.total - measurable,
    standing: STANDING,
    schemes: SCHEMES.map((s) => ({ scheme: s, name: SCHEME_NAMES[s], marks: schemeMarks(s), marks_at_stake: Math.round(marksAtStake(s) * 100) / 100, factor: weightFactors()[s], sbi_budget_sep: STANDING.schemes[s].budget, tara_target_this_month: tara ? tara[s] : null, standing: STANDING.schemes[s] })),
    live: { inactive: { total: live.total, over7: live.over7, over30: live.over30, over90: live.over90, never: live.never, pct30: live.pct30, max_pct: RULES.inactive.max_pct, data_through: live.data_through, stale: live.stale, as_of: live.as_of } },
    nominee: nomineeWindow(nowMs),
    fed: rules(db, businessId, nowMs).fed,
  };
}

module.exports = { passToOtherChains, feed, rules, schemeWeights, scorecard, liveInactivity, marksAtStake, weightFactors, schemeMarks, nomineeWindow, buildTopics, RULES, STANDING, SCORECARD, SOURCES, SCHEMES, itemId };
