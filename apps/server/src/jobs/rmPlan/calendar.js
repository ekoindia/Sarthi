'use strict';

// Working-day calendar for the RM plan. Pure date maths on YYYY-MM-DD strings
// (the IST calendar date) — no clocks, no timezones in here.
//
//   - Sundays are never working days.
//   - A few FIXED-date national holidays are built in. Festival holidays move
//     every year (Diwali, Dussehra, Holi, Eid...), so they are NOT guessed:
//     the business enters them in working_holiday.

const FIXED_HOLIDAYS = {
  '01-26': 'Republic Day',
  '08-15': 'Independence Day',
  '10-02': 'Gandhi Jayanti',
  '12-25': 'Christmas',
};

const pad = (n) => String(n).padStart(2, '0');

function parts(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return { y, m, d };
}

function dayOfWeek(dateStr) {
  const { y, m, d } = parts(dateStr);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function addDays(dateStr, n) {
  const { y, m, d } = parts(dateStr);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// holidays: Map<'YYYY-MM-DD', name> of the business's own declared holidays.
// -> { working: boolean, reason: string|null }
function dayStatus(dateStr, holidays = new Map()) {
  if (dayOfWeek(dateStr) === 0) return { working: false, reason: 'Sunday' };
  if (holidays.has(dateStr)) return { working: false, reason: holidays.get(dateStr) };
  const fixed = FIXED_HOLIDAYS[dateStr.slice(5)];
  if (fixed) return { working: false, reason: fixed };
  return { working: true, reason: null };
}

// Every working day of the month containing dateStr.
function workingDaysOfMonth(dateStr, holidays) {
  const { y, m } = parts(dateStr);
  const out = [];
  for (let d = 1; d <= daysInMonth(y, m); d += 1) {
    const ds = `${y}-${pad(m)}-${pad(d)}`;
    if (dayStatus(ds, holidays).working) out.push(ds);
  }
  return out;
}

// Working days from dateStr (inclusive) to the end of its month.
function workingDaysLeft(dateStr, holidays) {
  return workingDaysOfMonth(dateStr, holidays).filter((d) => d >= dateStr).length;
}

// First working day strictly after dateStr (looks ahead at most 14 days).
function nextWorkingDay(dateStr, holidays) {
  for (let i = 1; i <= 14; i += 1) {
    const ds = addDays(dateStr, i);
    if (dayStatus(ds, holidays).working) return ds;
  }
  return null;
}

// How busy a working day normally is, from Jul to Nov: 2nd and 4th Saturdays are quiet, other Saturdays a little lighter,
// the 8th to 14th is the busiest week and the last two weeks are quieter. Used to shape the daily target instead of a flat share.
const WEEK_RHYTHM = [1.01, 1.13, 1.01, 0.91, 0.94];
function dayWeight(dateStr) {
  const { d } = parts(dateStr);
  let w = 1;
  if (dayOfWeek(dateStr) === 6) w = (d >= 8 && d <= 14) || (d >= 22 && d <= 28) ? 0.75 : 0.85;
  return w * WEEK_RHYTHM[Math.min(4, Math.floor((d - 1) / 7))];
}

// Share of the REMAINING work that belongs to dateStr: its weight over the weights of all working days from it to month end.
// With no history this is 1 / workingDaysLeft on a flat month, so it falls back to the old behaviour.
function dayShare(dateStr, holidays) {
  const left = workingDaysOfMonth(dateStr, holidays).filter((x) => x >= dateStr);
  const total = left.reduce((a, x) => a + dayWeight(x), 0);
  return total > 0 ? dayWeight(dateStr) / total : 1;
}

module.exports = { dayWeight, dayShare, FIXED_HOLIDAYS, dayStatus, workingDaysOfMonth, workingDaysLeft, nextWorkingDay, addDays, dayOfWeek };
