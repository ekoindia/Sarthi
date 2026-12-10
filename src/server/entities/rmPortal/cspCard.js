'use strict';

// What an RM wants to see beside a CSP's name, in plain facts, from TARA's own tables (the Calling Sheet copy and the RM's own outcomes):
//   - a call reminder (follow-up due, according to what the RM recorded),
//   - the CSP's city and category,
//   - last month's DFS slab, and what this month still needs to reach the target slab,
//   - how many calls the sheet shows for them,
//   - whether the terminal is active or inactive,
//   - and, on click, the details: login days, transactions this month, last login, balance and who to contact.

const dfs = require('../../jobs/opportunities/dfs');
const sheetMap = require('../../sourceSync/sheetMap');

const PROMISE_WAIT_DAYS = 2; // the same wait the planner uses after "will do"

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const labels = (ym) => { const [y, m] = ym.split('-').map(Number); return { short: `${MON[m - 1]}'${String(y).slice(2)}`, long: `${dfs.MONTH_NAMES[m - 1]}'${String(y).slice(2)}`, name: `${dfs.MONTH_NAMES[m - 1]} ${y}` }; };
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };

function reminderFrom(outcomes, date) {
  const o = outcomes[0]; // newest recorded outcome, any day before today's list
  if (!o) return null;
  if (o.status === 'promised') {
    const due = addDays(o.date, PROMISE_WAIT_DAYS);
    return { kind: 'follow_up', due, overdue: due < date, text: due <= date ? `Follow up now — they promised to act when you spoke on ${dmy(o.date)}${o.note ? ` (“${o.note}”)` : ''}` : `Follow up on ${dmy(due)} — they promised to act on ${dmy(o.date)}` };
  }
  if (o.status === 'unreachable') return { kind: 'retry', due: date, overdue: false, text: `Try again — not reachable on ${dmy(o.date)}` };
  if (o.status === 'done') return { kind: 'spoke', due: null, overdue: false, text: `Last spoke on ${dmy(o.date)}${o.note ? ` (“${o.note}”)` : ''}` };
  return null;
}

function slabView(d, ym) {
  const prev = prevMonth(ym);
  const L = labels(ym);
  const lastKey = dfs.achievedKey(prev);
  const last = lastKey in d ? (dfs.byName(d[lastKey]) ? dfs.byName(d[lastKey]).name : 'No slab') : null;
  const counts = {};
  for (const [k, h] of [['pmjdy', 'PMJDY'], ['pmjjby', 'PMJJBY'], ['pmsby', 'PMSBY'], ['apy', 'APY']]) counts[k] = num(d[`MTD Achievement ${L.long} :: ${h}`]) || 0;
  const now = dfs.slabFromCounts(counts);
  const labelled = dfs.targetOf(d); // the sheet's own target label, priced from the table
  const target = (labelled && dfs.byName(labelled.name)) || dfs.SLABS.find((s) => !now || s.n > now.n) || null;
  let distance = null;
  if (target) {
    const plan = dfs.planToSlab(counts, target);
    distance = plan.already
      ? { already: true, text: `Already at the ${target.name} target` }
      : { already: false, text: `Needs ${plan.pick.filter((r) => r.more > 0).map((r) => `${r.more} more ${r.scheme.toUpperCase()}`).join(', ')} for ${target.name} (₹${target.inr.toLocaleString('en-IN')})`, extra_total: plan.extra_total };
  }
  return { last_month: { month: labels(prev).name, slab: last }, this_month: { slab_now: now ? now.name : 'No slab yet', target: target ? target.name : null, counts, distance } };
}

function cardFor(db, businessId, ref, { date, record, calls, outcomes }) {
  const s = record ? record.data : {};
  const ym = date.slice(0, 7);
  const L = labels(ym);
  const status = (s['Terminal Status'] || '').trim();
  const monthCalls = (calls || []).filter((c) => c.call_date.startsWith(ym));
  const last = (calls || [])[0] || null;
  const rmMarks = outcomes.length;
  return {
    city: [s.District, s.State].filter(Boolean).join(', ') || null,
    category: s['CSP Category'] || null,
    population: s.Population || null,
    status: status ? (/^active$/i.test(status) ? 'Active' : status) : null,
    calls: { this_month: monthCalls.length, total: (calls || []).length, last: last ? { date: last.call_date, status: last.status, owner: last.owner, remarks: last.remarks } : null, marked_by_rm: rmMarks },
    reminder: reminderFrom(outcomes, date),
    slab: slabView(s, ym),
    details: {
      month: L.name,
      login_days: num(s[`Total Login Day (${L.short})`]),
      transactions: num(s[`Total Transaction Count ${L.long}`]),
      matm_transactions: num(s[`mATM Transaction Count ${L.long}`]),
      inactivity_days: num(s[`Inactivity Days ${L.short}`]),
      last_login: s['Last login date'] || null,
      total_balance: num(s['Total Balance']),
      accounts: num(s['Total Accounts']),
      phone: s['CSP Mobile number'] || null,
      branch: [s['Branch Name'], s['Branch Code']].filter(Boolean).join(' · ') || null,
      branch_email: s['Branch Email'] || null,
      ao: s.AO || null,
      district_coordinator: s['District Coordinator'] || null,
      priority: s.Priority || null,
      sheet_message: s.Message || null,
      mATM: s['mATM Status (Yes/No)'] || null,
      passbook_printer: s['Passbook Printer Status'] || null,
    },
  };
}

/** Cards for many CSPs at once (the RM's list): ref -> card. */
function cardsFor(db, businessId, refs, { date }) {
  const out = new Map();
  if (!refs.length) return out;
  const records = new Map(sheetMap.asRecords(db, businessId).filter((r) => refs.includes(r.ref)).map((r) => [r.ref, { data: r.d }]));
  const calls = sheetMap.callMap(db, businessId);
  const outcomeRows = db.prepare(`SELECT external_ref, plan_date AS date, status, note FROM rm_daily_plan WHERE business_id = ? AND status != 'open' AND plan_date < ? AND plan_date >= ? ORDER BY plan_date DESC`).all(businessId, date, addDays(date, -30));
  const byRef = new Map();
  for (const o of outcomeRows) { if (!byRef.has(o.external_ref)) byRef.set(o.external_ref, []); byRef.get(o.external_ref).push(o); }
  for (const ref of refs) out.set(ref, cardFor(db, businessId, ref, { date, record: records.get(ref), calls: calls.get(ref), outcomes: byRef.get(ref) || [] }));
  return out;
}

module.exports = { cardsFor, cardFor, reminderFrom, slabView };
