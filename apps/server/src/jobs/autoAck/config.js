'use strict';

// Same cadence shape as jobs/nudgeSender/config.js: ticks frequently (no
// date-based cadence to wait on) so a plan that just came out of the Agent
// Sweep as safe-to-send doesn't sit idle until a human happens to look at
// the Plans screen.

const config = {
  autoAck: {
    enabled: true,
    tickMs: 60 * 1000,
  },
};

module.exports = { config };
