'use strict';

// Same shape as jobs/sheetSync/config.js and jobs/playbooks/config.js — a
// tiny always-on-but-inert-until-due timer. `timeOfDay` is deliberately after
// the Sheet Sync's own schedule so a day's fresh Calling Sheet data is
// already reflected in Goal progress before the Agent re-plans off it.
// Operator-requested anchor: the whole daily pipeline starts at 10:00 IST —
// sync at 10:00, this sweep at 10:30 (30-min buffer, same as before) — even
// though SBI Kiosk's real Calling Sheet doesn't actually go fresh until
// around noon IST, so the very first daily read can still reflect
// yesterday's numbers until the sheet itself updates later that day.
// `timeOfDay` is evaluated against the PROCESS clock, and this app runs
// inside Docker containers whose base image has no tzdata (setting TZ has no
// effect there), so the value here is 10:30 IST's real UTC equivalent
// (IST = UTC+5:30), not the literal IST wall-clock time.
const config = {
  agentSweep: {
    enabled: true,
    tickMs: 60 * 1000,
    timeOfDay: '05:00',
  },
};

module.exports = { config };
