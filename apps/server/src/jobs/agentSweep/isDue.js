'use strict';

// Daily-only cadence check — same semantics as jobs/sheetSync/isDue.js's
// 'daily' branch (duplicated rather than imported, same "each job track
// stays independently movable/deletable" rationale that file gives).

function parseTimeOfDay(timeOfDay) {
  const m = /^([0-1]?\d|2[0-3]):([0-5]\d)$/.exec(String(timeOfDay || ''));
  if (!m) throw new Error(`time_of_day must be HH:MM, got ${JSON.stringify(timeOfDay)}`);
  return { hours: Number(m[1]), minutes: Number(m[2]) };
}

// UTC, not the process's local timezone — every other "today" in this app
// (todayIso() in agentSweep/insights/supervisor runners, dashboard's
// today()) is a UTC calendar date via toISOString(). Building this with the
// local Date constructor instead used to mean time_of_day was silently
// reinterpreted in whatever TZ the process happened to run under — on the
// real deployment (container TZ=Asia/Kolkata) that made "05:00" fire at
// 05:00 IST (= 23:30 UTC the PREVIOUS day) instead of the intended 05:00
// UTC (10:30 IST), and because it ran before UTC midnight, the plans it
// generated were stamped with yesterday's UTC date — so the dashboard's
// "today" KPIs read 0 all morning even though a sweep had just run. Found
// live 2026-08-27.
function scheduledInstant(now, timeOfDay) {
  const { hours, minutes } = parseTimeOfDay(timeOfDay);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes, 0, 0));
}

function isDue({ now, timeOfDay, lastRunStartedAt }) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error('isDue requires a valid `now` Date');
  }
  const scheduledToday = scheduledInstant(now, timeOfDay);
  if (now.getTime() < scheduledToday.getTime()) return false;
  if (lastRunStartedAt != null && lastRunStartedAt >= scheduledToday.getTime()) return false;
  return true;
}

module.exports = { isDue, parseTimeOfDay };
