'use strict';

// Calendar-date helpers. The engine reasons in the Business's local calendar day
// (data-model §1.1 default_timezone drives month boundaries); dates enter as
// 'YYYY-MM-DD' strings already localized by the caller, so all math here is pure
// string/UTC-noon arithmetic — no floating tz drift, no Date.now() (kept deterministic
// and testable: the caller always passes an explicit `asOf`).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(d, label = 'date') {
  if (typeof d !== 'string' || !ISO_DATE.test(d)) {
    throw new Error(`${label} must be an ISO date YYYY-MM-DD, got ${JSON.stringify(d)}`);
  }
}

// Parse to a UTC Date anchored at noon so DST/tz never rolls the calendar day.
function toUtc(d) {
  assertIsoDate(d);
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day, 12, 0, 0));
}

function fromUtc(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(d, n) {
  const dt = toUtc(d);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fromUtc(dt);
}

// Inclusive day count from a→b (b - a). Negative if b < a.
function daysBetween(a, b) {
  const ms = toUtc(b).getTime() - toUtc(a).getTime();
  return Math.round(ms / 86400000);
}

function compare(a, b) {
  return daysBetween(b, a); // >0 if a after b
}

function isBefore(a, b) {
  return compare(a, b) < 0;
}
function isAfter(a, b) {
  return compare(a, b) > 0;
}
function isOnOrBefore(a, b) {
  return compare(a, b) <= 0;
}
function isOnOrAfter(a, b) {
  return compare(a, b) >= 0;
}

function lastDayOfMonth(year, month1) {
  // month1: 1..12
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

// The monthly-recurring period window containing `asOf`, honoring period_anchor_day
// (day the period resets; default 1). Returns { start, end, key }.
// - anchor 1  → calendar month, key 'YYYY-MM'.
// - anchor d>1 → runs day d of one month to day d-1 of the next; key = the start month.
function monthlyPeriodWindow(asOf, anchorDay = 1) {
  assertIsoDate(asOf, 'asOf');
  const dt = toUtc(asOf);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1; // 1..12
  const day = dt.getUTCDate();
  const anchor = Math.min(Math.max(anchorDay || 1, 1), 28);

  let startY = y;
  let startM = m;
  if (day < anchor) {
    // still in the period that began last month
    startM = m - 1;
    if (startM < 1) {
      startM = 12;
      startY = y - 1;
    }
  }
  const start = `${startY}-${String(startM).padStart(2, '0')}-${String(anchor).padStart(2, '0')}`;
  const end = anchor === 1
    ? `${startY}-${String(startM).padStart(2, '0')}-${String(lastDayOfMonth(startY, startM)).padStart(2, '0')}`
    : addDays(nextMonthAnchor(startY, startM, anchor), -1);
  const key = `${startY}-${String(startM).padStart(2, '0')}`;
  return { start, end, key };
}

function nextMonthAnchor(year, month1, anchor) {
  let ny = year;
  let nm = month1 + 1;
  if (nm > 12) {
    nm = 1;
    ny += 1;
  }
  return `${ny}-${String(nm).padStart(2, '0')}-${String(anchor).padStart(2, '0')}`;
}

// The period_key a ProgressEvent's occurred_on falls in, for a goal.
function periodKeyFor(goal, occurredOn) {
  if (goal.goal_type === 'one_time') return 'lifetime';
  return monthlyPeriodWindow(occurredOn, goal.period_anchor_day || 1).key;
}

module.exports = {
  ISO_DATE,
  assertIsoDate,
  addDays,
  daysBetween,
  compare,
  isBefore,
  isAfter,
  isOnOrBefore,
  isOnOrAfter,
  monthlyPeriodWindow,
  periodKeyFor,
  lastDayOfMonth,
};
