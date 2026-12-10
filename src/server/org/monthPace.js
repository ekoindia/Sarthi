'use strict';

// Is this month ahead of or behind last month, counted the honest way: the same days of each month, from the daily SBI numbers (src_daily).
// The commission projection on the main page is a model and can look better than the work being done; this is the work itself.
//
// Alongside the verdict it lists every reason the data can show, so the person reading it can match them to what they know (a bank strike, an
// account-opening problem, a system outage): fewer working days, each product up or down, days when the whole network dipped or nothing was
// reported, CSPs that went quiet or slowed, and where the fall sits. TARA does not know WHY a day dipped; it shows the day and by how much.

const calendar = require('../jobs/rmPlan/calendar');
const planner = require('../jobs/rmPlan/planner');

const PRODUCTS = [
  ['pmjdy', 'Account opening (PMJDY)'], ['pmjjby', 'PMJJBY'], ['pmsby', 'PMSBY'], ['apy', 'APY'], ['passbook', 'Passbook'], ['matm', 'mATM'],
];
const SECURITY = ['pmjjby', 'pmsby', 'apy']; // the social-security schemes
const DIP_BELOW = 0.6;        // a working day under 60% of that month's usual working day is a dip
const MIN_PRODUCT_BASE = 20;  // a product with fewer than this in the same days last month is too small to call a trend

const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);
const signed = (v) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${v}%`);
const n = (v) => Math.round(v).toLocaleString('en-IN');
const pad = (x) => String(x).padStart(2, '0');
const monthBefore = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// 'Sep-26' -> a number that sorts by calendar; 0 when it is not a month label
const monthIndex = (label) => { const m = /^([A-Za-z]{3})-(\d{2})$/.exec(String(label || '')); const i = m ? MON.indexOf(m[1].toLowerCase()) : -1; return i < 0 ? 0 : (2000 + Number(m[2])) * 12 + i + 1; };

function holidaysOf(db, businessId) {
  try { return planner.loadHolidays(db, businessId); } catch { return new Map(); }
}

function compute(db, businessId, { nowMs = Date.now(), circle = null } = {}) {
  // one circle's CSPs only: the circle must be a real one (it is placed in the SQL as text), and the figures that exist only for the whole business are left out
  const real = circle && db.prepare('SELECT 1 FROM csp_branch WHERE lho = ? LIMIT 1').get(circle) ? circle : null;
  if (circle && !real) return { available: false, reason: `There is no circle called "${circle}".` };
  const CF = real ? ` AND code IN (SELECT external_ref FROM csp_branch WHERE lho = '${real.replace(/'/g, "''")}')` : '';
  const today = planner.istDate(nowMs);
  const ym = today.slice(0, 7);
  const last = db.prepare(`SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?${CF} AND date >= ? AND date <= ?`).get(businessId, `${ym}-01`, `${ym}-31`).d;
  if (!last) return { available: false, reason: 'No daily numbers for this month have arrived yet.' };
  const prevYm = monthBefore(ym);
  const dayNo = Number(last.slice(8, 10));
  const win = { cur: [`${ym}-01`, last], prev: [`${prevYm}-01`, `${prevYm}-${pad(dayNo)}`] };
  const holidays = holidaysOf(db, businessId);

  const dayRows = (w) => db.prepare(`SELECT date, SUM(txn_count) AS txns, SUM(txn_gtv) AS gtv, SUM(pmjdy) AS pmjdy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(apy) AS apy, SUM(passbook) AS passbook, SUM(matm) AS matm,
                                            SUM(pmjdy + pmjjby + pmsby + apy + passbook) AS enrol
                                     FROM src_daily WHERE business_id = ?${CF} AND date BETWEEN ? AND ? GROUP BY date ORDER BY date`).all(businessId, w[0], w[1]);
  const cur = dayRows(win.cur);
  const prev = dayRows(win.prev);
  const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const working = (rows) => rows.filter((r) => calendar.dayStatus(r.date, holidays).working);

  const txnsNow = sum(cur, 'txns'); const txnsBefore = sum(prev, 'txns');
  const gtvNow = sum(cur, 'gtv'); const gtvBefore = sum(prev, 'gtv');
  const calDays = (from, to) => { const out = []; for (let d = from; d <= to; d = calendar.addDays(d, 1)) out.push(d); return out; };
  const wdNow = calDays(win.cur[0], win.cur[1]).filter((d) => calendar.dayStatus(d, holidays).working).length;
  const wdBefore = calDays(win.prev[0], win.prev[1]).filter((d) => calendar.dayStatus(d, holidays).working).length;
  const perWdNow = wdNow ? txnsNow / wdNow : 0; const perWdBefore = wdBefore ? txnsBefore / wdBefore : 0;

  const change = pct(txnsNow, txnsBefore);
  const products = PRODUCTS.map(([k, label]) => ({ key: k, label, security: SECURITY.includes(k), now: sum(cur, k), before: sum(prev, k), change_pct: pct(sum(cur, k), sum(prev, k)) }));
  const secNow = products.filter((p) => p.security).reduce((a, p) => a + p.now, 0);
  const secBefore = products.filter((p) => p.security).reduce((a, p) => a + p.before, 0);
  const secChange = pct(secNow, secBefore);
  // the verdict is the weaker of transactions and security schemes: either one falling is a decline
  const worse = [change, secChange].filter((v) => v !== null).sort((a, b) => a - b)[0];
  const verdict = worse === undefined ? 'unknown' : worse <= -1 ? 'down' : worse >= 1 ? 'up' : 'level';

  const reasons = [];

  // 1. the calendar
  if (wdNow !== wdBefore) {
    const pw = pct(perWdNow, perWdBefore);
    reasons.push({ key: 'calendar', tone: wdNow < wdBefore ? 'bad' : 'good', title: wdNow < wdBefore ? 'Fewer working days so far' : 'More working days so far',
      detail: `Days 1 to ${dayNo}: ${wdNow} working days this month against ${wdBefore} last month (Sundays and holidays left out). Per working day it is ${n(perWdNow)} transactions against ${n(perWdBefore)} (${signed(pw)}).` });
  } else {
    reasons.push({ key: 'calendar', tone: 'mute', title: 'Same number of working days', detail: `Days 1 to ${dayNo} have ${wdNow} working days in both months, so the comparison is fair.` });
  }

  // 2. each product
  const fell = products.filter((p) => p.before >= MIN_PRODUCT_BASE && p.change_pct !== null && p.change_pct <= -10).sort((a, b) => a.change_pct - b.change_pct);
  const rose = products.filter((p) => p.before >= MIN_PRODUCT_BASE && p.change_pct !== null && p.change_pct >= 10).sort((a, b) => b.change_pct - a.change_pct);
  if (fell.length) reasons.push({ key: 'products_down', tone: 'bad', title: `${fell.length} product${fell.length === 1 ? '' : 's'} sold clearly less`, detail: `${fell.map((p) => `${p.label}: ${n(p.now)} against ${n(p.before)} (${signed(p.change_pct)})`).join('. ')}.` });
  if (rose.length) reasons.push({ key: 'products_up', tone: 'good', title: 'What is holding it up', detail: `${rose.map((p) => `${p.label}: ${n(p.now)} against ${n(p.before)} (${signed(p.change_pct)})`).join('. ')}.` });

  // 3. days when the whole network dipped, or enrolments stopped being reported
  const dips = [];
  for (const [label, rows] of [['this month', cur], ['last month', prev]]) {
    const w = working(rows);
    const usual = median(w.map((r) => r.txns));
    const usualEnrol = median(w.map((r) => r.enrol));
    for (const r of rows) {
      if (!calendar.dayStatus(r.date, holidays).working) continue;
      if (usual > 0 && r.txns < usual * DIP_BELOW) dips.push({ date: r.date, month: label, kind: 'low', txns: r.txns, usual: Math.round(usual), pct_of_usual: Math.round((r.txns / usual) * 100) });
      else if (usualEnrol >= 50 && r.enrol === 0) dips.push({ date: r.date, month: label, kind: 'nothing_reported', txns: r.txns, usual: Math.round(usual), pct_of_usual: usual ? Math.round((r.txns / usual) * 100) : null });
    }
  }
  const dipsNow = dips.filter((d) => d.month === 'this month');
  const dipsBefore = dips.filter((d) => d.month === 'last month');
  const describeDip = (d) => (d.kind === 'nothing_reported'
    ? `${d.date}: ${n(d.txns)} transactions but no account opening or insurance enrolment reported by any CSP`
    : `${d.date}: ${n(d.txns)} transactions, ${d.pct_of_usual}% of a usual day (${n(d.usual)})`);
  if (dipsNow.length) reasons.push({ key: 'dip_days_now', tone: 'bad', title: `${dipsNow.length} day${dipsNow.length === 1 ? '' : 's'} this month when the whole network dipped`, detail: `${dipsNow.map(describeDip).join('. ')}. Match these to a bank strike, a holiday, a system outage or a reporting gap: TARA sees the day, not the cause.` });
  if (dipsBefore.length) reasons.push({ key: 'dip_days_before', tone: 'mute', title: `${dipsBefore.length} dip day${dipsBefore.length === 1 ? '' : 's'} last month, which flatter this comparison`, detail: `${dipsBefore.map(describeDip).join('. ')}. They lower last month's figure, so this month looks relatively better than it is.` });
  if (!dipsNow.length && !dipsBefore.length) reasons.push({ key: 'dip_days', tone: 'mute', title: 'No network-wide dip days', detail: 'No working day in either month was below 60% of a usual day, and no day went without enrolments being reported. A strike or outage does not show as a single bad day here.' });

  // 4. partners that went quiet or slowed
  const perCsp = db.prepare(`SELECT code, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_count ELSE 0 END) AS now_t, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_count ELSE 0 END) AS before_t
                             FROM src_daily WHERE business_id = ?${CF} AND date BETWEEN ? AND ? GROUP BY code`).all(win.cur[0], win.cur[1], win.prev[0], win.prev[1], businessId, win.prev[0], win.cur[1]);
  const quiet = perCsp.filter((c) => c.before_t > 0 && c.now_t === 0);
  const slowed = perCsp.filter((c) => c.before_t >= 50 && c.now_t > 0 && c.now_t <= c.before_t * 0.7);
  const faster = perCsp.filter((c) => c.before_t >= 50 && c.now_t >= c.before_t * 1.3);
  const activeNow = perCsp.filter((c) => c.now_t > 0).length; const activeBefore = perCsp.filter((c) => c.before_t > 0).length;
  const lost = perCsp.reduce((a, c) => a + Math.max(0, c.before_t - c.now_t), 0);
  const gained = perCsp.reduce((a, c) => a + Math.max(0, c.now_t - c.before_t), 0);
  const names = new Map(db.prepare('SELECT code, name, circle, district, rm_name FROM src_csp WHERE business_id = ?').all(businessId).map((r) => [r.code, r]));
  reasons.push({ key: 'partners', tone: quiet.length || slowed.length ? 'bad' : 'mute', title: 'Partners that went quiet or slowed',
    detail: `${activeNow} CSPs have transacted in days 1 to ${dayNo} against ${activeBefore} last month. ${quiet.length} that transacted then have not at all this month; ${slowed.length} (that did 50 or more) are down by 30% or more; ${faster.length} are up by 30% or more. Together the fallers lost ${n(lost)} transactions and the risers gained ${n(gained)}.` });
  const worst = perCsp.map((c) => ({ code: c.code, name: (names.get(c.code) || {}).name || c.code, drop: c.before_t - c.now_t, before: c.before_t, now: c.now_t })).filter((c) => c.drop > 0).sort((a, b) => b.drop - a.drop);
  if (worst.length) {
    const top = worst.slice(0, 10);
    const share = lost > 0 ? Math.round((top.reduce((a, c) => a + c.drop, 0) / lost) * 100) : null;
    reasons.push({ key: 'concentration', tone: 'mute', title: 'The ten biggest falls', detail: `${top.map((c) => `${c.name} (${c.code}) ${n(c.before)} to ${n(c.now)}`).join('; ')}${share !== null ? `. Together they are ${share}% of everything lost` : ''}.` });
  }

  // 5. where the fall sits
  const group = (keyOf) => {
    const m = new Map();
    for (const c of perCsp) { const k = keyOf(names.get(c.code)); if (!k) continue; const g = m.get(k) || { name: k, now: 0, before: 0 }; g.now += c.now_t; g.before += c.before_t; m.set(k, g); }
    return [...m.values()].map((g) => ({ ...g, change_pct: pct(g.now, g.before), drop: g.before - g.now })).filter((g) => g.before >= 200);
  };
  const where = (rows, label) => { const d = rows.sort((a, b) => b.drop - a.drop).filter((g) => g.drop > 0).slice(0, 3); return d.length ? `${label}: ${d.map((g) => `${g.name} ${signed(g.change_pct)} (${n(g.now)} against ${n(g.before)})`).join(', ')}` : null; };
  const whereParts = [where(group((r) => r && r.circle), 'Circles'), where(group((r) => r && r.rm_name), 'RMs'), where(group((r) => r && r.district), 'Districts')].filter(Boolean);
  if (whereParts.length) reasons.push({ key: 'where', tone: 'mute', title: 'Where the fall sits', detail: `${whereParts.join('. ')}. A district or circle falling much further than the rest points to something local, such as a strike or a connectivity problem there.` });

  const safe = (fn) => { try { return fn(); } catch { return null; } };
  const word = (v) => (v === null ? 'n/a' : signed(v));

  // 6. when in the month it fell: the same seven-day blocks of both months
  const blocks = [];
  for (let i = 0; i * 7 < dayNo; i++) {
    const from = i * 7 + 1; const to = Math.min(dayNo, from + 6);
    const inBlock = (rows) => rows.filter((r) => { const d = Number(r.date.slice(8, 10)); return d >= from && d <= to; });
    const a = inBlock(cur); const b = inBlock(prev);
    blocks.push({ from, to, txns_now: sum(a, 'txns'), txns_before: sum(b, 'txns'), enrol_now: sum(a, 'enrol'), enrol_before: sum(b, 'enrol') });
  }
  if (blocks.length) {
    const weakest = [...blocks].sort((x, y) => (pct(x.enrol_now, x.enrol_before) ?? 0) - (pct(y.enrol_now, y.enrol_before) ?? 0))[0];
    reasons.push({ key: 'rhythm', tone: 'bad', title: 'When in the month it fell',
      detail: `${blocks.map((b) => `days ${b.from}-${b.to}: transactions ${word(pct(b.txns_now, b.txns_before))}, enrolments ${word(pct(b.enrol_now, b.enrol_before))}`).join('; ')}. The weakest stretch for enrolments was days ${weakest.from}-${weakest.to} (${word(pct(weakest.enrol_now, weakest.enrol_before))}).` });
  }

  // 7. how big each transaction is: a fall in count with a steady value means fewer transactions, not smaller ones
  const ticketNow = txnsNow ? gtvNow / txnsNow : 0; const ticketBefore = txnsBefore ? gtvBefore / txnsBefore : 0;
  const ticketChange = pct(ticketNow, ticketBefore);
  reasons.push({ key: 'ticket', tone: 'mute', title: 'Value per transaction', detail: `₹${n(ticketNow)} a transaction against ₹${n(ticketBefore)} (${word(ticketChange)}). ${ticketChange !== null && ticketChange >= -1 ? 'People are not moving less money per transaction; there are fewer transactions.' : 'Each transaction is also smaller, so the fall is in both count and size.'}` });

  // 8. who: the biggest CSPs, the CSP tiers, rural against urban
  const bySize = [...perCsp].sort((a, b) => b.before_t - a.before_t);
  const fifth = Math.ceil(bySize.length / 5);
  const bands = [];
  for (let i = 0; i < 5; i++) { const part = bySize.slice(i * fifth, (i + 1) * fifth); if (part.length) bands.push({ i: i + 1, csps: part.length, before: part.reduce((a, c) => a + c.before_t, 0), now: part.reduce((a, c) => a + c.now_t, 0) }); }
  if (bands.length === 5) {
    reasons.push({ key: 'size', tone: bands[0].now < bands[0].before ? 'bad' : 'mute', title: 'Which CSPs: the biggest or the smallest',
      detail: `CSPs split into five equal groups by last month's transactions. ${bands.map((b) => `${b.i === 1 ? 'Biggest fifth' : b.i === 5 ? 'Smallest fifth' : `Group ${b.i}`}: ${n(b.now)} against ${n(b.before)} (${word(pct(b.now, b.before))})`).join('; ')}.` });
  }
  const sheetInfo = new Map((safe(() => db.prepare('SELECT code, population, terminal_status, last_login_date FROM sheet_csp WHERE business_id = ?').all(businessId)) || []).map((r) => [r.code, r]));
  const segment = (label, keyOf) => {
    const m = new Map();
    for (const c of perCsp) { const k = keyOf(c.code); if (!k) continue; const g = m.get(k) || { name: k, now: 0, before: 0, csps: 0 }; g.now += c.now_t; g.before += c.before_t; g.csps += 1; m.set(k, g); }
    const rows = [...m.values()].filter((g) => g.before >= 200).sort((a, b) => b.before - a.before);
    return rows.length > 1 ? `${label}: ${rows.map((g) => `${g.name} ${word(pct(g.now, g.before))} (${g.csps} CSPs)`).join(', ')}` : null;
  };
  const caps = (v) => (v ? v.trim().charAt(0).toUpperCase() + v.trim().slice(1).toLowerCase() : null);
  const segs = [segment('CSP tier', (c) => (names.get(c) || {}).category || null), segment('Area', (c) => caps((sheetInfo.get(c) || {}).population))].filter(Boolean);
  if (segs.length) reasons.push({ key: 'segments', tone: 'mute', title: 'Tier and area', detail: `${segs.join('. ')}.` });

  // 9. breadth and depth of selling: fewer CSPs selling, or each selling less
  const sellerCount = (w, k) => db.prepare(`SELECT COUNT(DISTINCT code) AS c FROM src_daily WHERE business_id = ?${CF} AND date BETWEEN ? AND ? AND ${k} > 0`).get(businessId, w[0], w[1]).c;
  const breadth = ['pmjdy', 'pmjjby', 'pmsby', 'apy'].map((k) => {
    const label = PRODUCTS.find((x) => x[0] === k)[1];
    const sn = sellerCount(win.cur, k); const sb = sellerCount(win.prev, k);
    const pn = products.find((x) => x.key === k);
    return { label, sn, sb, per_now: sn ? pn.now / sn : 0, per_before: sb ? pn.before / sb : 0, change: pct(sn, sb) };
  });
  reasons.push({ key: 'breadth', tone: breadth.some((b) => b.change !== null && b.change <= -10) ? 'bad' : 'mute', title: 'How many CSPs are selling, and how much each',
    detail: `${breadth.map((b) => `${b.label}: ${b.sn} CSPs sold it against ${b.sb} (${word(b.change)}), ${b.per_now.toFixed(1)} each against ${b.per_before.toFixed(1)}`).join('. ')}. Fewer sellers means CSPs have stopped offering it; fewer per seller means they offer it less.` });

  // 10. CSPs that have stopped: SBI's own rule, days since a CSP last transacted, at the same point of each month
  const idleAt = (to, days) => {
    const cut = calendar.addDays(to, -days);
    return db.prepare(`SELECT COUNT(*) AS c FROM (SELECT code, MAX(date) AS ld FROM src_daily WHERE business_id = ?${CF} AND date <= ? AND txn_count > 0 GROUP BY code) WHERE ld < ?`).get(businessId, to, cut).c;
  };
  const idle = [7, 14, 30].map((d) => ({ days: d, now: idleAt(win.cur[1], d), before: idleAt(win.prev[1], d) }));
  reasons.push({ key: 'dormant', tone: idle[0].now > idle[0].before ? 'bad' : 'mute', title: 'CSPs that have gone quiet (SBI counts a CSP inactive after 7 days)',
    detail: `With no transaction for 7 days: ${idle[0].now} CSPs against ${idle[0].before} at the same point last month; for 14 days: ${idle[1].now} against ${idle[1].before}; for 30 days: ${idle[2].now} against ${idle[2].before}.` });

  // 11. terminals and logins, as they stand now (the sheet keeps no history of these)
  if (sheetInfo.size) {
    const rows = [...sheetInfo.values()];
    const inactiveTerm = rows.filter((r) => r.terminal_status && r.terminal_status.trim().toLowerCase() !== 'active');
    const termCodes = new Set(inactiveTerm.map((r) => r.code));
    const tNow = perCsp.filter((c) => termCodes.has(c.code)).reduce((a, c) => a + c.now_t, 0);
    const tBefore = perCsp.filter((c) => termCodes.has(c.code)).reduce((a, c) => a + c.before_t, 0);
    const lastLogin = rows.map((r) => r.last_login_date).filter(Boolean);
    const stale = lastLogin.filter((d) => d < calendar.addDays(last, -7)).length;
    reasons.push({ key: 'terminals', tone: 'mute', title: 'Terminals and logins, as they stand now',
      detail: `${inactiveTerm.length} of ${rows.length} CSPs have an inactive terminal; they did ${n(tNow)} transactions this month against ${n(tBefore)} last month, so they are business already lost rather than the cause of this month's fall. ${stale} CSPs have not logged in for over 7 days and ${rows.length - lastLogin.length} have no login on record.` });
  }

  // 12. commission payment problems in the latest posted months: a CSP who is not paid has less reason to work
  const pay = real ? null : safe(() => db.prepare(`SELECT month, COUNT(*) AS csps, SUM(CASE WHEN pay_issue IS NOT NULL AND TRIM(pay_issue) <> '' THEN 1 ELSE 0 END) AS issues, SUM(CASE WHEN csp_paid = 'No' THEN 1 ELSE 0 END) AS unpaid, ROUND(SUM(penalty)) AS penalty
                                               FROM src_bc_payment WHERE business_id = ? GROUP BY month`).all(businessId));
  if (pay && pay.length) {
    const list = pay.filter((r) => monthIndex(r.month) > 0).sort((a, b) => monthIndex(a.month) - monthIndex(b.month)).slice(-4);
    if (list.length >= 2) {
      const latest = list[list.length - 1]; const earlier = list.slice(0, -1);
      const avgIssues = earlier.reduce((a, r) => a + r.issues, 0) / earlier.length;
      reasons.push({ key: 'payments', tone: latest.issues > avgIssues * 1.2 ? 'bad' : 'mute', title: 'Commission payment problems',
        detail: `${latest.month}: ${latest.issues} CSPs had a payment problem (about ${Math.round(avgIssues)} in the months before), ${latest.unpaid} not paid, penalties ₹${n(latest.penalty)}. CSPs with a problem by month: ${list.map((r) => `${r.month} ${r.issues}`).join(', ')}.` });
    }
  }

  // 13. where the last posted month's commission fell, by product
  const comm = real ? null : safe(() => db.prepare('SELECT month, product, ROUND(SUM(commission)) AS c FROM src_bc_product WHERE business_id = ? GROUP BY month, product').all(businessId));
  if (comm && comm.length) {
    const ms = [...new Set(comm.map((r) => r.month))].filter((m) => monthIndex(m) > 0).sort((a, b) => monthIndex(a) - monthIndex(b));
    if (ms.length >= 2) {
      const pm = ms[ms.length - 2]; const cm = ms[ms.length - 1];
      const by = new Map();
      for (const r of comm) { if (r.month !== pm && r.month !== cm) continue; const g = by.get(r.product) || { product: r.product, before: 0, now: 0 }; if (r.month === cm) g.now = r.c; else g.before = r.c; by.set(r.product, g); }
      const falls = [...by.values()].map((g) => ({ ...g, d: g.now - g.before })).filter((g) => g.d < 0).sort((a, b) => a.d - b.d).slice(0, 5);
      if (falls.length) reasons.push({ key: 'commission_products', tone: 'mute', title: `Where commission fell in ${cm} (the latest month SBI has posted)`, detail: `${falls.map((g) => `${g.product.toLowerCase()} ₹${n(g.before)} to ₹${n(g.now)}`).join('; ')}.` });
    }
  }

  // 14. the longer run
  const months = db.prepare(`SELECT substr(date, 1, 7) AS m, SUM(txn_count) AS t FROM src_daily WHERE business_id = ?${CF} GROUP BY m ORDER BY m DESC LIMIT 7`).all(businessId).filter((r) => r.m < ym && r.t > (real ? 500 : 50000)).reverse();
  if (months.length >= 3) reasons.push({ key: 'trend', tone: 'mute', title: 'The longer run', detail: `Full months, transactions: ${months.map((r) => `${r.m} ${n(r.t)}`).join(', ')}.` });

  return {
    available: true, circle: real, verdict, as_of: last, month: ym, prev_month: prevYm, days: dayNo,
    txns: { now: txnsNow, before: txnsBefore, change_pct: change },
    gtv: { now: Math.round(gtvNow), before: Math.round(gtvBefore), change_pct: pct(gtvNow, gtvBefore) },
    security: { now: secNow, before: secBefore, change_pct: secChange },
    per_working_day: { now: Math.round(perWdNow), before: Math.round(perWdBefore), change_pct: pct(perWdNow, perWdBefore), working_days_now: wdNow, working_days_before: wdBefore },
    active_csps: { now: activeNow, before: activeBefore },
    products, reasons, dips,
    note: 'Same days of each month, from the daily SBI numbers. TARA can show which days and where activity fell; it cannot know the cause (a strike, an outage), so the days are listed for you to match.',
  };
}

module.exports = { compute, DIP_BELOW };
