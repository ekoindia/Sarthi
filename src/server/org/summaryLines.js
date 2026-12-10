'use strict';

// The extra lines the daily scheme message carries beyond the CSP's own counts and focus: today's campaign line when its circle is in a campaign, then the monthly
// target line. One place builds them, so every path that writes the message writes the same text and the last check can verify each against its own source.
const campaign = require('./campaign');
const monthPlan = require('./monthPlan');

function forMessage(db, meId, { nowMs = Date.now() } = {}) {
  const lines = [campaign.lineFor(db, meId, { nowMs }), monthPlan.lineFor(db, meId, { nowMs })].filter(Boolean);
  return lines.length ? lines.join('\n\n') : null;
}

module.exports = { forMessage };
