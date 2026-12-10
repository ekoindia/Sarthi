'use strict';

// Pure cadence-evaluation logic — docs/JOB-PIPELINE-CHANGE.md §1.2. The scheduler tick is
// coarse (default 60s) and asks one question: is a run due now, and not already done for
// this window? Deriving due-ness from the *persisted* last-run timestamp (not an
// in-memory "next fire" counter) is what makes the timer crash-safe and restart-safe: a
// process restart that missed the exact fire still catches up, and a restart after the
// window already ran is correctly a no-op.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function parseTimeOfDay(timeOfDay) {
  const m = /^([0-1]?\d|2[0-3]):([0-5]\d)$/.exec(String(timeOfDay || ''));
  if (!m) throw new Error(`time_of_day must be HH:MM, got ${JSON.stringify(timeOfDay)}`);
  return { hours: Number(m[1]), minutes: Number(m[2]) };
}

// today's UTC calendar date at `timeOfDay`, as a Date — not the process's
// local timezone. Every other "today" in this app (todayIso() in the job
// runners, dashboard's today()) is a UTC calendar date via toISOString();
// building this with the local Date constructor instead used to mean
// time_of_day was silently reinterpreted in whatever TZ the process happens
// to run under — on the real deployment (container TZ=Asia/Kolkata) that
// shifted every job 5.5 hours off its documented UTC time and could run it
// before UTC midnight, misaligning it against the UTC calendar date used
// everywhere else. Found live 2026-08-27 (agentSweep/isDue.js has the same
// fix and the full incident note).
function scheduledInstant(now, timeOfDay) {
  const { hours, minutes } = parseTimeOfDay(timeOfDay);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes, 0, 0));
}

/**
 * isDue({ now, cadence, timeOfDay, dayOfWeek, lastRunStartedAt }) -> boolean
 *
 * - now:              Date, the tick's clock reading
 * - cadence:          'off' | 'daily' | 'weekly'
 * - timeOfDay:        'HH:MM' UTC, run time (ignored when cadence === 'off')
 * - dayOfWeek:        lowercase weekday name, required only when cadence === 'weekly'
 * - lastRunStartedAt: epoch ms of the last run's started_at, or null/undefined if none yet
 */
function isDue({ now, cadence, timeOfDay, dayOfWeek, lastRunStartedAt }) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error('isDue requires a valid `now` Date');
  }
  if (cadence === 'off' || cadence == null) return false;
  if (cadence !== 'daily' && cadence !== 'weekly') {
    throw new Error(`isDue: unknown cadence ${JSON.stringify(cadence)}`);
  }
  if (cadence === 'weekly') {
    if (!dayOfWeek) throw new Error('isDue: weekly cadence requires dayOfWeek');
    const today = WEEKDAYS[now.getUTCDay()];
    if (today !== String(dayOfWeek).toLowerCase()) return false;
  }

  const scheduledToday = scheduledInstant(now, timeOfDay);
  if (now.getTime() < scheduledToday.getTime()) return false; // not yet time today
  if (lastRunStartedAt != null && lastRunStartedAt >= scheduledToday.getTime()) return false; // already ran this window
  return true;
}

// cadence -> the freshness window in ms ('off' has no cadence to be late against).
function cadenceWindowMs(cadence) {
  if (cadence === 'daily') return 24 * 60 * 60 * 1000;
  if (cadence === 'weekly') return 7 * 24 * 60 * 60 * 1000;
  return Infinity;
}

module.exports = { isDue, cadenceWindowMs, parseTimeOfDay, WEEKDAYS };
