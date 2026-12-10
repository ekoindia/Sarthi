'use strict';

// Pure cadence-evaluation for a Job — same "derive due-ness from the persisted last
// run" idea as apps/server/src/jobs/contextRefresh/isDue.js (crash/restart-safe), reduced
// to the two cadences a Job actually has: 'hourly' (due once >= 1h has elapsed since
// the last run) and 'daily' (due once per day at `time_of_day`). 'manual' is never
// due — it only ever runs via POST /jobs/{id}/run.

const HOUR_MS = 60 * 60 * 1000;

function parseTimeOfDay(timeOfDay) {
  const m = /^([0-1]?\d|2[0-3]):([0-5]\d)$/.exec(String(timeOfDay || ''));
  if (!m) throw new Error(`time_of_day must be HH:MM, got ${JSON.stringify(timeOfDay)}`);
  return { hours: Number(m[1]), minutes: Number(m[2]) };
}

// UTC, not the process's local timezone — see agentSweep/isDue.js's header
// for the real bug this fixes (found live 2026-08-27): the local Date
// constructor silently reinterpreted time_of_day in whatever TZ the process
// runs under, which on the real deployment (container TZ=Asia/Kolkata) fired
// jobs 5.5 hours off their documented UTC time and misaligned their run
// against the UTC calendar date used everywhere else in this app.
function scheduledInstant(now, timeOfDay) {
  const { hours, minutes } = parseTimeOfDay(timeOfDay);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes, 0, 0));
}

// isDue({ now, cadence, timeOfDay, lastRunStartedAt }) -> boolean
function isDue({ now, cadence, timeOfDay, lastRunStartedAt }) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error('isDue requires a valid `now` Date');
  }
  if (cadence === 'manual') return false;

  if (cadence === 'hourly') {
    if (lastRunStartedAt == null) return true;
    return now.getTime() - lastRunStartedAt >= HOUR_MS;
  }

  if (cadence === 'daily') {
    const scheduledToday = scheduledInstant(now, timeOfDay);
    if (now.getTime() < scheduledToday.getTime()) return false;
    if (lastRunStartedAt != null && lastRunStartedAt >= scheduledToday.getTime()) return false;
    return true;
  }

  throw new Error(`isDue: unknown cadence ${JSON.stringify(cadence)}`);
}

module.exports = { isDue, parseTimeOfDay };
