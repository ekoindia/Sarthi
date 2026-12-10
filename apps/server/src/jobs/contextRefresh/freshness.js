'use strict';

// Staleness is a READ-TIME derivation, never a stored boolean, so it stays correct as the
// clock advances without any writer touching every row at midnight — docs/JOB-PIPELINE-
// CHANGE.md §1.8. One function backs every surface that renders a freshness badge
// (ME profile, dashboard KPI, plan freshness badge) so they can never disagree.

const { cadenceWindowMs } = require('./isDue');

/**
 * freshnessOf(snapshot, cadence, now, staleGraceFactor) -> 'fresh' | 'stale' | 'unknown'
 *
 * - snapshot:         { context_refreshed_at: epoch ms | null } or null/undefined
 * - cadence:          'off' | 'daily' | 'weekly'
 * - now:              Date
 * - staleGraceFactor: tolerance multiplier on the cadence window (default 1.5)
 */
function freshnessOf(snapshot, cadence, now, staleGraceFactor = 1.5) {
  if (!snapshot || snapshot.context_refreshed_at == null) return 'unknown';
  const ageMs = now.getTime() - snapshot.context_refreshed_at;
  const window = cadenceWindowMs(cadence);
  if (window === Infinity) return 'fresh'; // cadence 'off' — nothing to be late against
  return ageMs <= window * staleGraceFactor ? 'fresh' : 'stale';
}

module.exports = { freshnessOf };
