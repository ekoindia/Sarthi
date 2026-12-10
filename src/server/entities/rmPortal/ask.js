'use strict';

// "Ask" for RMs: type a question about a CSP in normal words (English or Hinglish) and get an
// answer made ONLY of real figures read from the database. Nothing is generated: a small
// understanding layer finds (1) which of the RM's own CSPs the question is about and (2) what is
// being asked, and every sentence of the answer is a template filled from stored data. When it
// cannot tell, it says so and offers what it can answer — it never guesses a number.
//
// Scope: an RM can only ask about CSPs whose rm_name is theirs; anyone else's is "not in your list".

const scoring = require('../../jobs/growthScoring/scoring');
const { productLedger } = require('../../jobs/growthScoring/runner');
const cspFacts = require('./cspFacts');
const dfsRule = require('../../jobs/opportunities/dfs');
const { projectCsps } = require('../../jobs/commissionForecast/runner');

const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// ----------------------------------------------------------------------------------------------
// 1. Which CSP?
// ----------------------------------------------------------------------------------------------

const STOP = new Set(
  ('the a an of is are was for to in on at and or me my you your ji sir madam ka ki ke ko se me mein hai hain kya kitna kitni kitne batao bata bataye bataiye tell show give what whats how when why who which csp csps ' +
    'customer partner kiosk number phone mobile earn earned earning commission income kamai transaction transactions txn this month last abhi tak pace status about details detail summary overview call called calls history').split(' ')
);

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// -> { csp } | { ambiguous: [csp...] } | { none: true }
function findCsp(csps, question, lastRef) {
  const q = norm(question);
  const compact = q.replace(/\s/g, '');
  // an explicit CSP code wins
  const byCode = csps.find((c) => compact.includes(String(c.external_ref).toLowerCase()));
  if (byCode) return { csp: byCode };

  const words = q.split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
  const scored = [];
  for (const c of csps) {
    const nameTokens = norm(c.full_name).split(' ').filter((t) => t.length >= 3);
    if (nameTokens.length === 0) continue;
    let hit = 0;
    for (const t of nameTokens) {
      if (words.some((w) => w === t || (w.length >= 5 && t.length >= 5 && editDistanceAtMostOne(w, t)))) hit += 1;
    }
    if (hit > 0) scored.push({ c, hit, coverage: hit / nameTokens.length });
  }
  if (scored.length) {
    const bestHit = Math.max(...scored.map((s) => s.hit));
    const top = scored.filter((s) => s.hit === bestHit);
    if (top.length === 1) return { csp: top[0].c };
    const full = top.filter((s) => s.coverage === 1);
    if (full.length === 1) return { csp: full[0].c };
    return { ambiguous: top.slice(0, 6).map((s) => s.c) };
  }
  // a follow-up like "and his phone?" uses the CSP we were just talking about
  if (lastRef) {
    const last = csps.find((c) => c.external_ref === lastRef);
    if (last) return { csp: last, carried: true };
  }
  return { none: true };
}

// ----------------------------------------------------------------------------------------------
// 2. What is being asked?
// ----------------------------------------------------------------------------------------------

const LEXICON = {
  login: ['login', 'log in', 'logged in', 'login day', 'login days', 'last login', 'login kiya', 'login kab', 'login kitne'],
  earnings: ['earn', 'earned', 'earning', 'earnings', 'commission', 'income', 'revenue', 'kamai', 'kamayi', 'kamaya', 'kama', 'paisa', 'paise', 'amdani', 'profit', 'product', 'products', 'aeps'],
  pace: ['transaction', 'transactions', 'txn', 'txns', 'pace', 'this month', 'is mahine', 'abhi tak', 'activity', 'kaam', 'lenden', 'target', 'daily', 'roz', 'din'],
  slab: ['slab', 'balance', 'avg balance', 'average balance', 'deposit', 'jama'],
  schemes: ['pmjdy', 'apy', 'pmsby', 'pmjjby', 'scheme', 'schemes', 'focus', 'dfs', 'insurance', 'pension', 'jan dhan', 'bima', 'enrolment', 'enrollment', 'account', 'accounts'],
  calls: ['called', 'last call', 'call history', 'spoke', 'baat', 'last time', 'kab', 'history', 'note', 'notes', 'contacted', 'contact history', 'when did', 'phone kiya'],
  phone: ['phone', 'number', 'mobile', 'nambar', 'contact number', 'call karu', 'dial'],
  infra: ['terminal', 'active', 'inactive', 'matm', 'printer', 'passbook', 'login', 'logged', 'device', 'machine', 'branch', 'district', 'band', 'chalu'],
  whatToSay: ['say', 'talk', 'script', 'bolu', 'bolna', 'kahun', 'kya kahu', 'kya bolu', 'what to say', 'why call', 'why', 'kyun', 'kyu', 'priority'],
  projection: ['will earn', 'projected', 'projection', 'forecast', 'expected', 'expect', 'month end', 'month-end', 'end tak', 'estimate', 'kitna karenge', 'kitna kamayenge', 'is mahine kitna', 'full month', 'poore mahine'],
  overview: ['about', 'tell me', 'summary', 'overview', 'details', 'batao', 'bata', 'sab', 'all', 'kaisa', 'kaisi', 'status', 'how is', 'how are', 'info', 'jankari'],
};

// longer phrases first so "average balance" is not read as just "balance"
function detectIntents(question) {
  const q = ` ${norm(question)} `;
  const found = [];
  for (const [intent, words] of Object.entries(LEXICON)) {
    const hit = words.some((w) => (w.includes(' ') ? q.includes(` ${w} `) || q.includes(w) : q.includes(` ${w} `)));
    if (hit) found.push(intent);
  }
  // "number" alone is ambiguous with counts; only treat it as phone when nothing about counts is asked
  return found;
}

// whole-portfolio questions (no single CSP)
function detectPortfolio(question) {
  const q = ` ${norm(question)} `;
  const has = (...ws) => ws.some((w) => q.includes(w));
  // "have not done any transaction", "koi transaction nahi", "zero txn", "idle" ...
  if (/ (no|not|nahi|nahin|zero|without|bina|koi) .{0,30}(transaction|transactions|transact|txn|txns|kaam|activity)/.test(q) || /(transaction|txn|kaam) .{0,20} (nahi|nahin|zero) /.test(q) || has(' dormant', ' idle', 'inactive csp')) return 'idle';
  if (has('earning less', 'below usual', 'kam kama', 'kam kamai', 'girawat', 'declin', 'neeche', 'gir gaye', 'gir raha')) return 'less';
  if (has(' top ', ' best ', 'sabse zyada', 'sabse jyada', 'highest', 'zyada kama')) return 'top';
  if (has('pending', 'baaki', 'left to call', 'calls today', 'aaj ke call', 'how many calls', 'kitne call')) return 'pending';
  return null;
}

// ----------------------------------------------------------------------------------------------
// 3. Real data for one CSP
// ----------------------------------------------------------------------------------------------

function newestBy(rows) {
  return [...rows].sort((a, b) => scoring.parseMonth(b.month) - scoring.parseMonth(a.month))[0] || null;
}

function gatherFacts(db, sourceDb, { businessId, rmName, csp, nowMs = Date.now(), projectionAll = null }) {
  const ref = csp.external_ref;
  const scores = (metric) => db.prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND level = 'csp' AND node_key = ?").all(businessId, metric, ref);
  const commRows = scores('commission');
  const actRows = scores('activity');
  const comm = newestBy(commRows);
  const act = actRows.find((r) => r.provisional) || newestBy(actRows);
  const trend = commRows.sort((a, b) => scoring.parseMonth(a.month) - scoring.parseMonth(b.month)).map((r) => ({ month: r.month, revenue: r.revenue, status: r.status }));

  const snapRow = require('../../sourceSync/sheetMap').recordOf(db, businessId, ref);
  const snap = snapRow ? snapRow.data : {};

  const calls = require('../../sourceSync/sheetMap').callHistory(db, businessId, ref).map((r) => ({ date: r.call_date, status: r.status || '', remarks: r.remarks || '', owner: r.owner || '' }));

  const plans = db
    .prepare('SELECT plan_date, status, note, priority, reasons, talk_points, opening_line, daily_target_txns, daily_target_inr, recoverable_inr FROM rm_daily_plan WHERE business_id = ? AND rm_name = ? AND external_ref = ? ORDER BY plan_date DESC LIMIT 12')
    .all(businessId, rmName, ref);

  const levers = {};
  const day = db.prepare('SELECT MAX(as_of) AS d FROM opportunity_csp WHERE business_id = ?').get(businessId).d;
  if (day) {
    for (const r of db.prepare('SELECT lever_key, monthly_inr, detail FROM opportunity_csp WHERE business_id = ? AND as_of = ? AND external_ref = ?').all(businessId, day, ref)) levers[r.lever_key] = { inr: r.monthly_inr, detail: parse(r.detail) };
  }

  const goals = db
    .prepare(
      `SELECT pa.external_ref AS ref, pa.name AS name, g.target_value AS target, g.progress_value AS progress
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
        WHERE g.business_id = ? AND g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref IN ('pmjdy', 'apy', 'pmsby', 'pmjjby', 'login-days', 'total-transactions')`
    )
    .all(businessId, csp.id);

  let products = null;
  if (sourceDb && comm) {
    try {
      const prevIdx = scoring.parseMonth(comm.month) - 1;
      const prev = scoring.monthLabel(prevIdx);
      const top = sourceDb.prepare('SELECT product, SUM(commission) AS c FROM bc_products WHERE code = ? AND month = ? GROUP BY product ORDER BY c DESC LIMIT 4').all(ref, comm.month);
      const ledger = productLedger(sourceDb, ref, [prev, comm.month]);
      const falls = ledger.map((p) => ({ product: p.product, before: p[prev] || 0, after: p[comm.month] || 0 })).filter((p) => p.before - p.after > 300).sort((a, b) => (b.before - b.after) - (a.before - a.after)).slice(0, 3);
      products = { month: comm.month, prev, top, falls };
    } catch {
      products = null;
    }
  }
  let scheme = null;
  let pattern = null;
  let lines = null;
  let projection = null;
  if (sourceDb) {
    try {
      scheme = cspFacts.schemeFacts(sourceDb, ref);
      if (scheme) {
        pattern = cspFacts.activityPattern(sourceDb, ref, scheme.windows);
        lines = cspFacts.businessLines(sourceDb, ref, scheme.windows);
      }
    } catch {
      scheme = pattern = lines = null;
    }
    try {
      const all = projectionAll || projectCsps(db, sourceDb, { businessId, nowMs });
      if (all && all.byCode.has(ref)) projection = { ...all, mine: all.byCode.get(ref), byCode: undefined };
    } catch {
      projection = null;
    }
  }
  return { csp, comm, act, trend, snap, snapAt: snapRow ? snapRow.synced_at : null, calls, plans, levers, goals, products, scheme, pattern, lines, projection };
}

// ----------------------------------------------------------------------------------------------
// 4. Plain-language answers, every number from `facts`
// ----------------------------------------------------------------------------------------------

const STATUS_WORD = { grow: 'earning more than usual', stable: 'earning about as usual', degrow: 'earning less than usual' };
const OUTCOME_WORD = { done: 'Spoke', promised: 'Said they will do it', unreachable: 'Not reachable', open: 'Not marked' };
const niceDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const SECTIONS = {
  earnings(f) {
    if (!f.comm) return { heading: 'Earnings', lines: ['No commission figure is stored for this CSP yet.'] };
    const c = f.comm;
    const lines = [`In ${c.month} (the latest month SBI has posted) they earned ${inr(c.revenue)}; their usual is ${inr(c.comparator)}${c.growth_pct === null ? '' : ` (${c.growth_pct >= 0 ? '+' : ''}${c.growth_pct.toFixed(0)}%)`}. They are ${STATUS_WORD[c.status]}.`];
    if (c.rank_in_parent) lines.push(`Rank ${c.rank_in_parent} of ${c.sibling_count} in their district.`);
    if (f.trend.length > 1) lines.push(`Month by month: ${f.trend.slice(-4).map((t) => `${t.month} ${inr(t.revenue)}`).join(', ')}.`);
    if (f.products && f.products.top.length) lines.push(`Biggest earners in ${f.products.month}: ${f.products.top.map((p) => `${p.product.toLowerCase()} ${inr(p.c)}`).join(', ')}.`);
    if (f.lines) {
      const L = f.lines;
      if (L.stopped.length) lines.push(`Stopped doing (compared with ${f.scheme.windows.prev_month}, same number of days): ${L.stopped.map((x) => `${x.type.toLowerCase()} (was ${x.last_month} a month)`).join(', ')}.`);
      if (L.fell.length) lines.push(`Doing much less: ${L.fell.map((x) => `${x.type.toLowerCase()} (${x.this_month} now, ${x.last_month} last month)`).join(', ')}.`);
      if (L.started.length) lines.push(`New this month: ${L.started.map((x) => `${x.type.toLowerCase()} (${x.this_month})`).join(', ')}.`);
    }
    if (f.products && f.products.falls.length) lines.push(`Fell the most since ${f.products.prev}: ${f.products.falls.map((p) => `${p.product.toLowerCase()} (${inr(p.before)} to ${inr(p.after)})`).join(', ')}.`);
    return { heading: 'Earnings', lines };
  },
  pace(f) {
    if (!f.act && !f.scheme) return { heading: 'This month', lines: ['No transaction figure is stored for this CSP yet.'] };
    const lines = [];
    if (f.act) {
      const a = f.act;
      lines.push(a.revenue === 0 ? `No transaction yet in ${a.month}.` : `${Math.round(a.revenue)} transactions so far in ${a.month}; about ${Math.round(a.comparator)} should be done by now (${STATUS_WORD[a.status].replace('earning', 'doing')}).`);
    }
    if (f.scheme) {
      const w = f.scheme.windows;
      lines.push(`Same dates last month (1 to ${Number(w.mtd[1].slice(8))} ${w.prev_month}) they did ${f.scheme.txn_lmtd}; so far this month ${f.scheme.txn_mtd}.`);
    }
    if (f.pattern) {
      const z = f.pattern.zero_days_this_month;
      lines.push(z.length ? `${z.length} day${z.length === 1 ? '' : 's'} with no transaction this month so far (${f.pattern.zero_days_last_month_same_window} in the same days last month).` : 'They transacted on every day so far this month.');
    }
    const p = f.plans[0];
    if (p && p.daily_target_txns > 0) lines.push(`Their daily target from now is ${Math.round(p.daily_target_txns)} transactions (about ${inr(p.daily_target_inr)} a day).`);
    return { heading: 'This month so far', lines };
  },
  slab(f) {
    const s = f.levers.avg_balance_slab;
    const lines = [];
    if (s && s.detail) lines.push(`SBI's sheet says they earn ${inr(s.detail.current)} on average balance now and could earn ${inr(s.detail.potential)} — ${inr(s.inr)} more a month${s.detail.deposit > 0 ? `; about ${inr(s.detail.deposit)} more in deposits is asked` : ''}. Customers need to keep a higher balance all month.`);
    else lines.push('The sheet shows no higher balance slab to move up to for this CSP.');
    const m = String(f.snap['Message'] || '').replace(/\s+/g, ' ').trim();
    if (m) lines.push(`Sheet message: "${m.slice(0, 220)}${m.length > 220 ? '…' : ''}"`);
    return { heading: 'Average balance slab', lines };
  },
  schemes(f) {
    const lines = [];
    const by = Object.fromEntries(f.goals.map((g) => [g.ref, g]));
    if (f.scheme) {
      const w = f.scheme.windows;
      for (const k of ['pmjdy', 'pmjjby', 'pmsby', 'apy']) {
        const r = f.scheme.products[k];
        if (!r.target && !r.mtd && !r.lmtd) continue;
        lines.push(`${k.toUpperCase()}: ${r.mtd} so far (${r.lmtd} by the same date last month)${r.target ? `, target ${r.target}, ${r.gap} to go — ${r.feasibility}` : ', no target set'}.`);
      }
      if (lines.length === 0) lines.push(`No PMJDY, PMJJBY, PMSBY or APY enrolments and no targets are recorded for this CSP in ${w.cur_month} so far.`);
      // where the four counts put them on SBI's slab ladder, and what the next step needs
      const counts = Object.fromEntries(['pmjdy', 'pmjjby', 'pmsby', 'apy'].map((k) => [k, f.scheme.products[k].mtd]));
      const now = dfsRule.slabFromCounts(counts);
      const sheetTarget = f.levers.dfs_slab && f.levers.dfs_slab.detail ? dfsRule.byName(f.levers.dfs_slab.detail.target_slab) : null;
      const next = sheetTarget && (!now || sheetTarget.n > now.n) ? sheetTarget : dfsRule.SLABS.find((x) => !now || x.n === now.n + 1) || null;
      lines.push(now ? `On this month's counts they are at ${now.name} (₹${now.inr.toLocaleString('en-IN')} extra incentive, average-balance commission at ${now.abm_pct}%).` : 'On this month\'s counts they are not at any slab yet. A slab needs 3 of the 4 schemes to meet its column.');
      if (next) {
        const plan = dfsRule.planToSlab(counts, next);
        if (!plan.already) lines.push(`To reach ${next.name} (₹${next.inr.toLocaleString('en-IN')} and average-balance commission at ${next.abm_pct}%): ${plan.pick.map((r) => (r.more === 0 ? `${r.scheme.toUpperCase()} done` : `${r.scheme.toUpperCase()} ${r.more} more (${r.have} of ${r.threshold})`)).join(', ')}.`);
      }
      lines.push(`${w.days_remaining} days left in ${w.cur_month}.`);
    } else {
      const parts = ['pmjdy', 'apy', 'pmsby', 'pmjjby'].filter((k) => by[k]).map((k) => `${k.toUpperCase()} ${Math.round(by[k].progress)} of ${Math.round(by[k].target)}`);
      if (parts.length) lines.push(`This month: ${parts.join(', ')}.`);
      else lines.push('No scheme targets are stored for this CSP.');
    }
    const d = f.levers.dfs_slab;
    if (d && d.detail) lines.push(`Their target is ${d.detail.target_slab} (${inr(d.detail.target_inr)} incentive); last month they earned ${inr(d.detail.last_inr)} on it.`);
    const pm = f.levers.pmjjby;
    if (pm && pm.detail) lines.push(`PMJJBY pays ${inr(pm.detail.rate)} per enrolment: ${pm.detail.remaining} still to go is worth ${inr(pm.inr)}.`);
    return { heading: 'Focus products', lines };
  },
  projection(f) {
    const p = f.projection;
    if (!p) return { heading: 'This month, projected', lines: ['There is not enough data to project this CSP yet.'] };
    const m = p.mine;
    const lo = m.projected_inr * (1 - p.band_pct / 100);
    const hi = m.projected_inr * (1 + p.band_pct / 100);
    const lines = [`For ${p.month}: about ${inr(m.accrued_inr)} counted so far (day ${p.days_elapsed} of ${p.days_in_month}) and on course for about ${inr(m.projected_inr)} by month end — likely ${inr(lo)} to ${inr(hi)}.`];
    if (f.comm) lines.push(`Their usual is ${inr(f.comm.comparator)} a month; ${f.comm.month} (latest SBI has posted) was ${inr(f.comm.revenue)}.`);
    lines.push('This is an estimate from the transactions done so far. SBI posts the real figure about a month later.');
    return { heading: 'This month, projected', lines };
  },
  calls(f) {
    const lines = [];
    const mine = f.plans.filter((p) => p.status !== 'open');
    if (mine.length) lines.push(...mine.slice(0, 4).map((p) => `${niceDate(p.plan_date)}: ${OUTCOME_WORD[p.status]}${p.note ? ` — "${p.note}"` : ''}`));
    else lines.push('You have not recorded a call with this CSP yet.');
    if (f.calls.length) {
      const c = f.calls[0];
      lines.push(`Last call in the Calling Sheet: ${niceDate(c.date)}${c.status ? ` (${c.status})` : ''}${c.owner ? ` by ${c.owner}` : ''}${c.remarks ? ` — "${c.remarks}"` : ''}.`);
    }
    return { heading: 'Calls', lines };
  },
  phone(f) {
    return { heading: 'Phone', lines: [f.csp.phone_e164 ? `${f.csp.phone_e164}` : 'No phone number is stored for this CSP.'] };
  },
  infra(f) {
    const s = f.snap;
    const get = (k) => (s[k] === undefined || s[k] === '' ? null : s[k]);
    const lines = [];
    if (get('Terminal Status')) lines.push(`Terminal: ${s['Terminal Status']}${get('Terminal Remarks') ? ` ("${s['Terminal Remarks']}")` : ''}.`);
    if (get('Last login date')) lines.push(`Last login: ${s['Last login date']}.`);
    const hw = [get('mATM Status (Yes/No)') && `mATM ${s['mATM Status (Yes/No)']}`, get('Passbook Printer Status') && `passbook printer ${s['Passbook Printer Status']}`].filter(Boolean);
    if (hw.length) lines.push(`Equipment: ${hw.join(', ')}.`);
    const place = [s['Branch Name'], s['District'], s['State']].filter(Boolean).join(', ');
    if (place) lines.push(`Branch and place: ${place}.`);
    return { heading: 'Terminal and place', lines: lines.length ? lines : ['Nothing about the terminal is stored for this CSP.'] };
  },
  whatToSay(f) {
    const p = f.plans[0];
    if (!p) return { heading: 'Whether to call', lines: ['This CSP is not on any call list yet.'] };
    const lines = [`On the list for ${niceDate(p.plan_date)} (${p.priority === 'urgent' ? 'call first' : p.priority === 'high' ? 'important' : 'normal'}): ${(parse(p.reasons) || []).join('; ') || 'below its share of the target'}.`];
    const tp = parse(p.talk_points) || [];
    lines.push(...tp.slice(0, 4));
    if (p.opening_line) lines.push(`You could open with: "${p.opening_line}"`);
    return { heading: 'What to say', lines };
  },
};

// "Total Login Day (Oct'26)" — the latest month in the Calling Sheet snapshot that has a figure
SECTIONS.login = function login(f) {
  const s = f.snap || {};
  const monthKeys = Object.keys(s).map((k) => /^Total Login Day \((\w+'\d\d)\)$/.exec(k)).filter(Boolean).map((m) => m[1]);
  const lines = [];
  const latest = monthKeys.length ? monthKeys[monthKeys.length - 1] : null;
  if (latest && s[`Total Login Day (${latest})`] !== undefined && s[`Total Login Day (${latest})`] !== '') lines.push(`Login days in ${latest.replace("'", ' 20')}: ${s[`Total Login Day (${latest})`]}.`);
  if (s['Last login date']) lines.push(`Last login: ${s['Last login date']}.`);
  const inact = Object.keys(s).filter((k) => /^Inactivity Days \w+'\d\d$/.test(k)).pop();
  if (inact && s[inact] !== '') lines.push(`Days with no transaction in ${inact.replace('Inactivity Days ', '').replace("'", ' 20')}: ${s[inact]}.`);
  return { heading: 'Logins', lines: lines.length ? lines : ['No login figure is stored for this CSP yet.'] };
};

const ORDER = ['whatToSay', 'earnings', 'projection', 'pace', 'slab', 'schemes', 'calls', 'login', 'infra', 'phone'];

// ----------------------------------------------------------------------------------------------
// Answers for the CSP THEMSELVES (the voice AI on a live call). Same engine, same real figures, but only the parts that belong to the
// CSP: not the RM's call history or advice ("what to say", "calls"), not the phone number. A question about anything else is answered
// with what can be shared, never with a guess.
// ----------------------------------------------------------------------------------------------
const CSP_FACING = ['earnings', 'projection', 'pace', 'slab', 'schemes', 'login', 'infra'];

function askAbout(db, sourceDb, { businessId, csp, rmName, question, nowMs = Date.now(), projectionAll = null }) {
  const q = String(question || '').trim().slice(0, 300);
  const intents = q ? detectIntents(q) : [];
  const f = gatherFacts(db, sourceDb, { businessId, rmName, csp, nowMs, projectionAll });
  const wanted = ORDER.filter((k) => intents.includes(k));
  const allowed = wanted.filter((k) => CSP_FACING.includes(k)).filter((k) => !(k === 'infra' && wanted.includes('login')));
  if (wanted.length && !allowed.length) {
    return { understood: false, sections: [{ heading: 'What I can tell you', lines: ['I can share your earnings, this month\'s transactions, your scheme progress and your logins. I cannot share anything else on this call.'] }] };
  }
  if (allowed.length) return { understood: true, sections: allowed.map((k) => SECTIONS[k](f)) };
  return { understood: false, sections: [...overviewSections(f).filter((x) => x.heading !== 'Calls' && x.heading !== 'Who spoke to them'), SECTIONS.login(f)] };
}

// A plain-text picture of one CSP, prepared BEFORE the call (the same facts the AI would be asked for).
function briefing(db, sourceDb, { businessId, csp, rmName, nowMs = Date.now(), projectionAll = null }) {
  const f = gatherFacts(db, sourceDb, { businessId, rmName, csp, nowMs, projectionAll });
  const sections = [SECTIONS.earnings(f), SECTIONS.projection(f), SECTIONS.pace(f), SECTIONS.schemes(f), SECTIONS.login(f), SECTIONS.infra(f)];
  return sections.map((x) => `${x.heading}: ${x.lines.join(' ')}`).join('\n');
}

function overviewSections(f) {
  const out = [SECTIONS.earnings(f), SECTIONS.projection(f), SECTIONS.pace(f)];
  const sl = f.levers.avg_balance_slab || f.levers.dfs_slab;
  if (sl) out.push(f.levers.avg_balance_slab ? SECTIONS.slab(f) : SECTIONS.schemes(f));
  out.push(SECTIONS.calls(f));
  return out;
}

const HELP = [
  'Gajender Singh ki kamai kitni hai?',
  'How many transactions has Asha Devi done this month?',
  'What should I say to 1A850247?',
  'Which of my CSPs have not done any transaction this month?',
];

// ----------------------------------------------------------------------------------------------
// 5. Whole-portfolio questions
// ----------------------------------------------------------------------------------------------

function portfolioAnswer(db, { businessId, rmName, csps, kind }) {
  const names = new Map(csps.map((c) => [c.external_ref, c.full_name]));
  const rows = (metric) => db.prepare("SELECT node_key, revenue, comparator, growth_pct, status, month, provisional FROM growth_score WHERE business_id = ? AND metric = ? AND level = 'csp' AND rm_name = ?").all(businessId, metric, rmName);
  const latest = (rs) => {
    const best = new Map();
    for (const r of rs) {
      const cur = best.get(r.node_key);
      if (!cur || scoring.parseMonth(r.month) > scoring.parseMonth(cur.month)) best.set(r.node_key, r);
    }
    return [...best.values()];
  };
  if (kind === 'top' || kind === 'less') {
    const c = latest(rows('commission'));
    const month = c[0] ? c[0].month : null;
    const list = kind === 'top' ? [...c].sort((a, b) => b.revenue - a.revenue).slice(0, 5) : c.filter((r) => r.status === 'degrow').sort((a, b) => (b.comparator - b.revenue) - (a.comparator - a.revenue)).slice(0, 8);
    return {
      heading: kind === 'top' ? `Your top earners in ${month}` : `CSPs earning less than usual in ${month}`,
      lines: list.length ? list.map((r) => `${names.get(r.node_key) || r.node_key} — ${inr(r.revenue)}${kind === 'less' ? ` (usual ${inr(r.comparator)})` : ''}`) : ['None found.'],
    };
  }
  if (kind === 'idle') {
    const a = latest(rows('activity')).filter((r) => r.provisional && r.revenue === 0 && r.comparator > 0);
    return { heading: 'No transaction yet this month', lines: a.length ? [`${a.length} of your CSPs: ${a.slice(0, 12).map((r) => names.get(r.node_key) || r.node_key).join(', ')}${a.length > 12 ? ', …' : ''}.`] : ['Every CSP of yours has transacted this month.'] };
  }
  if (kind === 'pending') {
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const r = db.prepare("SELECT COUNT(*) AS n, SUM(status = 'open') AS open FROM rm_daily_plan WHERE business_id = ? AND rm_name = ? AND plan_date = ?").get(businessId, rmName, today);
    return { heading: "Today's calls", lines: [r.n ? `${r.open || 0} of ${r.n} calls are still to do today.` : "There is no call list for today yet."] };
  }
  return null;
}

// ----------------------------------------------------------------------------------------------
// entry point
// ----------------------------------------------------------------------------------------------

function ask(db, sourceDb, { businessId, rmName, question, lastRef = null, nowMs = Date.now() }) {
  const q = String(question || '').trim().slice(0, 300);
  if (!q) return { kind: 'help', answer: [{ heading: 'Ask about any of your CSPs', lines: ['Type a question in your own words, for example:'] }], suggestions: HELP };

  const csps = db.prepare("SELECT id, external_ref, full_name, phone_e164 FROM micro_entrepreneur WHERE business_id = ? AND rm_name = ? AND deleted_at IS NULL AND status = 'active'").all(businessId, rmName);

  const found = findCsp(csps, q, lastRef);
  if (found.csp) {
    const intents = detectIntents(q);
    const f = gatherFacts(db, sourceDb, { businessId, rmName, csp: found.csp, nowMs });
    const sections = intents.length ? ORDER.filter((k) => intents.includes(k)).map((k) => SECTIONS[k](f)) : overviewSections(f);
    if (intents.includes('overview')) {
      const extra = overviewSections(f);
      for (const s of extra) if (!sections.some((x) => x.heading === s.heading)) sections.push(s);
    }
    return {
      kind: 'csp',
      csp: { name: found.csp.full_name, external_ref: found.csp.external_ref },
      answer: sections.length ? sections : overviewSections(f),
      suggestions: [`What should I say to ${found.csp.full_name.split(' ')[0]}?`, `When did I last speak to ${found.csp.full_name.split(' ')[0]}?`, `${found.csp.full_name.split(' ')[0]} ka phone number`],
      data_note: `Earnings are for the latest month SBI has posted${f.comm ? ` (${f.comm.month})` : ''}; transactions are counted through ${f.scheme ? f.scheme.windows.latest : 'yesterday'}. Commission SBI has not posted yet is unknown, not zero.`,
      facts: {
        commission: f.comm && { month: f.comm.month, earned: Math.round(f.comm.revenue), usual: Math.round(f.comm.comparator), status: f.comm.status, rank: f.comm.rank_in_parent, of: f.comm.sibling_count },
        activity: f.act && { month: f.act.month, so_far: Math.round(f.act.revenue), expected_by_now: Math.round(f.act.comparator) },
        windows: f.scheme && f.scheme.windows,
        schemes: f.scheme && f.scheme.products,
        zero_days: f.pattern && f.pattern.zero_days_this_month,
        business_lines: f.lines,
        projection: f.projection && { month: f.projection.month, as_of: f.projection.as_of, accrued: Math.round(f.projection.mine.accrued_inr), projected: Math.round(f.projection.mine.projected_inr), band_pct: f.projection.band_pct },
        levers: f.levers,
        recorded_calls: f.plans.filter((x) => x.status !== 'open').map((x) => ({ date: x.plan_date, status: x.status, note: x.note })),
      },
    };
  }
  if (found.ambiguous) {
    return { kind: 'which', answer: [{ heading: 'Which CSP do you mean?', lines: found.ambiguous.map((c) => `${c.full_name} (${c.external_ref})`) }], suggestions: found.ambiguous.slice(0, 4).map((c) => `${q} ${c.external_ref}`) };
  }
  const portfolio = detectPortfolio(q);
  if (portfolio) {
    const a = portfolioAnswer(db, { businessId, rmName, csps, kind: portfolio });
    if (a) return { kind: 'portfolio', answer: [a], suggestions: HELP.slice(0, 2) };
  }
  return {
    kind: 'not_understood',
    answer: [{ heading: 'I could not tell which CSP you mean', lines: ['Only your own CSPs can be asked about. Try the CSP name or code with what you want to know, for example:'] }],
    suggestions: HELP,
  };
}

module.exports = { ask, askAbout, briefing, CSP_FACING, findCsp, detectIntents, detectPortfolio, editDistanceAtMostOne, HELP };
