'use strict';

// What an RM sees beyond today's list: their call history (every day, every call, the
// outcome and note they recorded) and a view of each of their CSPs with that CSP's own
// history. Everything is scoped to the RM's rm_name and read-only.

const rmRepository = require('./repository');

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
};

function tally(rows) {
  const t = { total: rows.length, spoke: 0, will_do: 0, unreachable: 0, not_marked: 0 };
  for (const r of rows) {
    if (r.status === 'done') t.spoke += 1;
    else if (r.status === 'promised') t.will_do += 1;
    else if (r.status === 'unreachable') t.unreachable += 1;
    else t.not_marked += 1;
  }
  t.handled = t.total - t.not_marked;
  return t;
}

// historyForRm -> { month: { label, ...tally }, days: [{ date, ...tally, calls: [...] }] }, newest day first.
// `today` is the IST date; today's own calls are included so the RM sees the day so far.
function historyForRm(db, { businessId, rmName, today, days = 30 }) {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT plan_date, id, external_ref, csp_name, phone, priority, status, note, reasons, rank, outcome_at
         FROM rm_daily_plan WHERE business_id = ? AND rm_name = ? AND plan_date >= ? AND plan_date <= ?
        ORDER BY plan_date DESC, rank ASC`
    )
    .all(businessId, rmName, from, today);
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.plan_date)) byDate.set(r.plan_date, []);
    byDate.get(r.plan_date).push(r);
  }
  const monthPrefix = today.slice(0, 7);
  return {
    month: { label: monthPrefix, ...tally(rows.filter((r) => r.plan_date.startsWith(monthPrefix))) },
    days: [...byDate.entries()].map(([date, list]) => ({
      date,
      ...tally(list),
      calls: list.map((r) => ({
        id: r.id, external_ref: r.external_ref, name: r.csp_name, phone: r.phone, priority: r.priority, status: r.status, note: r.note,
        reason: (parse(r.reasons) || [])[0] || null,
      })),
    })),
  };
}

// cspsForRm -> every active CSP of this RM with this month's picture and the last contact.
function cspsForRm(db, { businessId, rmName }) {
  const mes = db
    .prepare("SELECT id, external_ref, full_name, phone_e164 FROM micro_entrepreneur WHERE business_id = ? AND rm_name = ? AND deleted_at IS NULL AND status = 'active' ORDER BY full_name")
    .all(businessId, rmName);
  const comm = rmRepository.growthForRm(db, { businessId, rmName, metric: 'commission' });
  const act = rmRepository.growthForRm(db, { businessId, rmName, metric: 'activity' });
  const commBy = new Map(((comm && comm.csps) || []).map((c) => [c.external_ref, c]));
  const actBy = new Map(((act && act.csps) || []).map((c) => [c.external_ref, c]));
  const tripped = new Set(rmRepository.tripwireCsps(db, { businessId, rmName, metric: 'commission' }));

  const last = new Map();
  for (const r of db
    .prepare("SELECT external_ref, plan_date, status, note FROM rm_daily_plan WHERE business_id = ? AND rm_name = ? AND status != 'open' ORDER BY plan_date DESC")
    .all(businessId, rmName)) {
    if (!last.has(r.external_ref)) last.set(r.external_ref, { date: r.plan_date, status: r.status, note: r.note });
  }

  return {
    commission_month: comm ? comm.month : null,
    activity_month: act ? act.month : null,
    csps: mes.map((m) => {
      const c = commBy.get(m.external_ref);
      const a = actBy.get(m.external_ref);
      return {
        external_ref: m.external_ref,
        name: m.full_name,
        phone: m.phone_e164 || null,
        earned_inr: c ? Math.round(c.revenue) : null,
        usual_inr: c ? Math.round(c.comparator) : null,
        earnings_status: c ? c.status : null,
        declining_two_months: tripped.has(m.external_ref),
        month_txns: a ? Math.round(a.revenue) : null,
        expected_txns: a ? Math.round(a.comparator) : null,
        pace_status: a ? a.status : null,
        last_contact: last.get(m.external_ref) || null,
      };
    }),
  };
}

// cspDetail -> null unless the CSP belongs to this RM; otherwise the CSP's full call history.
function cspDetail(db, { businessId, rmName, ref }) {
  const me = db
    .prepare("SELECT id, external_ref, full_name, phone_e164 FROM micro_entrepreneur WHERE business_id = ? AND rm_name = ? AND external_ref = ? AND deleted_at IS NULL")
    .get(businessId, rmName, String(ref || ''));
  if (!me) return null;
  const history = db
    .prepare('SELECT plan_date, status, note, priority, reasons FROM rm_daily_plan WHERE business_id = ? AND rm_name = ? AND external_ref = ? ORDER BY plan_date DESC')
    .all(businessId, rmName, me.external_ref)
    .map((r) => ({ date: r.plan_date, status: r.status, note: r.note, priority: r.priority, reason: (parse(r.reasons) || [])[0] || null }));
  const date = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const card = require('./cspCard').cardsFor(db, businessId, [me.external_ref], { date }).get(me.external_ref);
  return { external_ref: me.external_ref, name: me.full_name, phone: me.phone_e164 || null, history, card };
}

module.exports = { historyForRm, cspsForRm, cspDetail };
