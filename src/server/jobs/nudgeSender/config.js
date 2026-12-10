'use strict';

// Unlike Sheet Sync/Agent Sweep's daily cadence, sending is triggered by a
// human's "Acknowledge" click, not a date — so this ticks frequently rather
// than once a day, picking up newly-acknowledged Nudges promptly.

const config = {
  nudgeSender: {
    enabled: true,
    tickMs: 60 * 1000,
  },
};

module.exports = { config };
