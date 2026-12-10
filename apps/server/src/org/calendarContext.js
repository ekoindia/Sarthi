'use strict';

const calendar = require('../jobs/rmPlan/calendar');

// The calendar the agents hold as context: which days are public holidays, festivals and bank closings, and what each of them has actually done to
// activity in the daily SBI numbers. It is saved once at the top agent and passed down every agent below it (like the SBI directives), and the
// commission projection reads it, so a day that is known to be quiet is not counted as a normal one.
//
//   Listed days   dated and sourced. Only days the sources agree on are listed as certain; a festival date that the sources disagree on is
//                 listed and marked "confirm" rather than guessed. State festivals (Durga Puja, Chhath, Eid, Muharram...) move with the moon
//                 and with the state, so they are NOT listed: declare them in the business's own holidays (Calls > RM calls today).
//   Bank closings every 2nd and 4th Saturday (RBI rule) and every Sunday, worked out from the date.
//   Effect        measured, never assumed: for each kind of day, the day's transactions against a normal day of that weekday in the same data.
//                 Where there is no past day of a kind to measure, the projection assumes the stated default and the card says so.

const HOLIDAYS = [
  { date: '2026-08-15', name: 'Independence Day', kind: 'national', certain: true, source: 'national holiday' },
  { date: '2026-10-02', name: 'Gandhi Jayanti', kind: 'national', certain: true, source: 'national holiday' },
  { date: '2026-10-20', name: 'Dussehra (Vijaya Dashami)', kind: 'festival', certain: false, source: 'Keka Delhi list and RBI-based lists give 20 Oct; BankBazaar central list omits it. The daily numbers fell to 44% of a normal day on 20 Oct.' },
  { date: '2026-11-08', name: 'Diwali (Lakshmi Puja)', kind: 'festival', certain: false, source: 'BankBazaar central list and Keka Delhi list give 8 Nov (a Sunday); one other list gives 9-11 Nov. Confirm with the RBI holiday matrix.' },
  { date: '2026-12-25', name: 'Christmas', kind: 'national', certain: true, source: 'national holiday' },
];
const DEFAULT_FACTOR = { festival: 0.5, national: 0.5, sat_2nd: 0.9, sat_4th: 0.8 }; // used only where no past day of that kind can be measured
const MIN_F = 0.2;

const pad = (n) => String(n).padStart(2, '0');
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const pct = (v) => `${Math.round(v * 100)}%`;
const dayNo = (d) => Number(d.slice(8, 10));
const dow = (d) => calendar.dayOfWeek(d);
/** 1..5 for the nth Saturday of its month, 0 when the date is not a Saturday */
const nthSaturday = (d) => (dow(d) === 6 ? Math.floor((dayNo(d) - 1) / 7) + 1 : 0);
const bankSaturday = (d) => { const n = nthSaturday(d); return n === 2 || n === 4 ? n : 0; };
const holidayOn = (d) => HOLIDAYS.find((h) => h.date === d) || null;

/** What each kind of day has done to transactions, from the daily numbers. Null parts mean no past day of that kind to measure. */
function measure(db, businessId) {
  const rows = db.prepare('SELECT date, SUM(txn_count) AS t FROM src_daily WHERE business_id = ? GROUP BY date').all(businessId).filter((r) => r.t > 0);
  const by = new Map(rows.map((r) => [r.date, r.t]));
  const usualWeekday = median(rows.filter((r) => { const w = dow(r.date); return w >= 1 && w <= 5 && !holidayOn(r.date); }).map((r) => r.t));
  const satPlain = rows.filter((r) => dow(r.date) === 6 && !bankSaturday(r.date) && !holidayOn(r.date)).map((r) => r.t);
  const satOther = median(satPlain);
  const sundays = rows.filter((r) => dow(r.date) === 0 && !holidayOn(r.date)).map((r) => r.t);
  const ratioOf = (list, base) => (list.length && base > 0 ? mean(list) / base : null);
  const sat2 = rows.filter((r) => nthSaturday(r.date) === 2 && !holidayOn(r.date)).map((r) => r.t);
  const sat4 = rows.filter((r) => nthSaturday(r.date) === 4 && !holidayOn(r.date)).map((r) => r.t);
  const holidays = HOLIDAYS.map((h) => {
    const t = by.get(h.date);
    const base = dow(h.date) === 6 ? satOther : usualWeekday;
    return { ...h, observed_txns: t === undefined ? null : t, ratio: t === undefined || dow(h.date) === 0 || !base ? null : t / base };
  });
  const kindRatio = (kind) => { const r = holidays.filter((h) => h.kind === kind && h.ratio !== null).map((h) => h.ratio); return r.length ? { value: median(r), n: r.length } : null; };
  return {
    usual_weekday: Math.round(usualWeekday),
    sunday: { ratio: ratioOf(sundays, usualWeekday), n: sundays.length },
    sat_other: { txns: Math.round(satOther), n: satPlain.length },
    sat_2nd: { ratio: ratioOf(sat2, satOther), n: sat2.length },
    sat_4th: { ratio: ratioOf(sat4, satOther), n: sat4.length },
    holidays,
    festival: kindRatio('festival'),
    national: kindRatio('national'),
  };
}

/**
 * How much of a normal day of its weekday a given date should be, on top of what the weekday weights already say: 1 for an ordinary day.
 * Only dates that carry a known effect differ: a 2nd or 4th Saturday, and a listed holiday that falls Monday to Saturday.
 */
function dayFactor(db, businessId) {
  let m = null;
  try { m = measure(db, businessId); } catch { m = null; }
  const ratio = (measured, fallback) => Math.max(MIN_F, Math.min(1, measured !== null && measured !== undefined ? measured : fallback));
  const f2 = ratio(m && m.sat_2nd.n >= 2 ? m.sat_2nd.ratio : null, DEFAULT_FACTOR.sat_2nd);
  const f4 = ratio(m && m.sat_4th.n >= 2 ? m.sat_4th.ratio : null, DEFAULT_FACTOR.sat_4th);
  const fKind = { festival: ratio(m && m.festival ? m.festival.value : null, DEFAULT_FACTOR.festival), national: ratio(m && m.national ? m.national.value : null, DEFAULT_FACTOR.national) };
  let entered = new Set();
  try { entered = new Set(db.prepare('SELECT date FROM working_holiday WHERE business_id = ?').all(businessId).map((r) => r.date)); } catch { /* none entered */ }
  return (date) => {
    if (entered.has(date) && dow(date) !== 0 && !holidayOn(date)) return fKind.festival; // a holiday the business entered itself is as quiet as a festival has been
    const h = holidayOn(date);
    if (h) return dow(date) === 0 ? 1 : fKind[h.kind];
    const n = bankSaturday(date);
    return n === 2 ? f2 : n === 4 ? f4 : 1;
  };
}

/** Every date in [from, to] that is not an ordinary day, with the effect the projection will use. */
function upcoming(db, businessId, from, days = 60) {
  const f = dayFactor(db, businessId);
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = calendar.addDays(from, i);
    const h = holidayOn(d);
    const bs = bankSaturday(d);
    if (!h && !bs) continue;
    out.push({
      date: d, weekday: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dow(d)],
      name: h ? h.name : `${bs === 2 ? '2nd' : '4th'} Saturday (banks closed)`,
      kind: h ? h.kind : 'bank_saturday', certain: h ? h.certain : true, factor: Math.round(f(d) * 100) / 100,
      note: h && dow(d) === 0 ? 'A Sunday already: nothing extra' : null,
    });
  }
  return out;
}

const SOURCES_NOTE = 'Public holidays, festivals and bank closings. Only days the lists agree on are certain; the others say "confirm". State festivals are not listed: declare them as holidays.';

function topics(db, businessId, nowMs) {
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  const m = measure(db, businessId);
  const eff = [];
  if (m.sunday.ratio !== null) eff.push(`Sundays run at about ${pct(m.sunday.ratio)} of a normal weekday`);
  if (m.sat_4th.ratio !== null && m.sat_4th.n >= 2) eff.push(`a 4th Saturday (banks closed) at ${pct(m.sat_4th.ratio)} of an ordinary Saturday`);
  if (m.sat_2nd.ratio !== null && m.sat_2nd.n >= 2) eff.push(`a 2nd Saturday at ${pct(m.sat_2nd.ratio)}`);
  for (const h of m.holidays.filter((x) => x.ratio !== null)) eff.push(`${h.name} (${h.date}) at ${pct(h.ratio)}`);
  const up = upcoming(db, businessId, today, 45).filter((u) => !u.note);
  return [
    { key: 'calendar_effects', text: `Calendar effects measured from the daily numbers: ${eff.join('; ')}. Plan call days and targets around quiet days; do not read a quiet bank holiday as a CSP slowing down.`, because: 'Measured from the daily SBI numbers, same weekday against a normal day.' },
    { key: 'calendar_ahead', text: up.length ? `Quiet days ahead: ${up.map((u) => `${u.date} ${u.name}${u.certain ? '' : ' (confirm the date)'}, expect about ${pct(u.factor)} of a normal day`).join('; ')}.` : 'No known holiday or bank closing in the next 45 days.', because: 'Public holidays, festivals and the 2nd and 4th Saturday bank closings.', until: null },
  ];
}

const itemId = (businessId, key) => `calendar:${businessId}:${key}`;

/** Saved once at the top agent and passed down every agent below, like the SBI directives. Skipped when fed in the last six hours unless forced. */
function feed(db, businessId, { nowMs = Date.now(), force = false } = {}) {
  const top = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'co' AND status <> 'retired' LIMIT 1").get(businessId);
  if (!top) return { items: 0, skipped: 'no top agent' };
  const last = db.prepare('SELECT created_at FROM context_item WHERE id = ?').get(itemId(businessId, 'calendar_effects'));
  if (!force && last && nowMs - last.created_at < 6 * 3600e3) return { items: 0, skipped: 'fed recently' };
  const sbi = require('./sbi');
  const { passDown } = require('./instructions');
  const list = topics(db, businessId, nowMs);
  const upsert = db.prepare(`INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, created_by, created_at)
                             VALUES (?, ?, ?, NULL, 'calendar', 'calendar', ?, 'normal', ?, NULL, 'calendar', ?)
                             ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`);
  db.exec('SAVEPOINT calendar_feed');
  try {
    for (const t of list) {
      const id = itemId(businessId, t.key);
      upsert.run(id, businessId, top.id, JSON.stringify({ topic: t.key, text: t.text, because: t.because, source: 'Calendar' }), nowMs, nowMs);
      passDown(db, { businessId, contextId: id, nodeId: top.id, nowMs });
      sbi.passToOtherChains(db, { businessId, contextId: id, topId: top.id, nowMs });
    }
    db.exec('RELEASE calendar_feed');
  } catch (e) {
    db.exec('ROLLBACK TO calendar_feed; RELEASE calendar_feed');
    throw e;
  }
  return { items: list.length };
}

/** What the screen shows: every kind of day with its measured effect, the days ahead, and how each projection uses them. */
function overview(db, businessId, nowMs = Date.now()) {
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  let declared = [];
  try { declared = db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ? ORDER BY date').all(businessId); } catch { declared = []; }
  const m = measure(db, businessId);
  const fed = db.prepare('SELECT created_at FROM context_item WHERE id = ?').get(itemId(businessId, 'calendar_effects'));
  return {
    as_of: nowMs, note: SOURCES_NOTE, fed: Boolean(fed), fed_at: fed ? fed.created_at : null,
    agents_holding: db.prepare("SELECT COUNT(DISTINCT i.node_id) AS n FROM agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'calendar' AND c.business_id = ?").get(businessId).n,
    items: db.prepare("SELECT COUNT(*) AS n FROM context_item WHERE kind = 'calendar' AND business_id = ?").get(businessId).n,
    usual_weekday_txns: m.usual_weekday,
    kinds: [
      { key: 'sunday', name: 'Sundays', ratio: m.sunday.ratio, observed_days: m.sunday.n, used: 'Rest day in the RM plan and the monthly plan; the projection uses the weekday weights.' },
      { key: 'sat_4th', name: '4th Saturday (banks closed)', ratio: m.sat_4th.ratio, observed_days: m.sat_4th.n, used: `Projection counts it at ${pct(dayFactor(db, businessId)('2026-10-24'))} of an ordinary Saturday.` },
      { key: 'sat_2nd', name: '2nd Saturday (banks closed)', ratio: m.sat_2nd.ratio, observed_days: m.sat_2nd.n, used: `Projection counts it at ${pct(dayFactor(db, businessId)('2026-10-10'))} of an ordinary Saturday.` },
    ],
    holidays: m.holidays.map((h) => ({ date: h.date, name: h.name, kind: h.kind, certain: h.certain, source: h.source, ratio: h.ratio, observed_txns: h.observed_txns, past: h.date <= today })),
    ahead: upcoming(db, businessId, today, 60),
    declared,
    not_listed: [
      'State and regional festivals (Durga Puja, Chhath, Eid, Muharram, Guru Nanak Jayanti, Pongal, Onam and others): they move with the moon and differ by state. Declare them as holidays for the RM plan.',
      'Bank strikes and bank half-yearly closing: not known in advance. A strike shows only as a day when the whole network dipped, on the Dashboard.',
      'Festival weeks (the days around Diwali, Holi, Eid): travel and shop closures lower activity beyond the day itself; this is not modelled.',
    ],
    used_by: [
      { who: 'Commission projection', how: 'Counts the remaining days of the month with the factors above for 2nd and 4th Saturdays and the listed holidays, on top of the weekday weights.' },
      { who: 'Monthly plan and RM plan', how: 'Working days left come from Sundays, the fixed national holidays and the holidays declared for the business. They do not yet use the festival dates above.' },
    ],
  };
}

module.exports = { HOLIDAYS, measure, dayFactor, upcoming, topics, feed, overview, bankSaturday, nthSaturday };
