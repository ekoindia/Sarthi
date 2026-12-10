'use strict';

// Evidence chips — the atomic unit of a GROUNDED plan (Feature 2, ARCH-CHANGE §4;
// API-CONTRACT-CHANGE §1.1-§1.2). Each chip cites ONE piece of real partner context that
// drove the plan (performance trend, pace, tier, location, tenure, award), so an operator
// can see the plan is individualised, not templated.
//
// Chips are built HERE, in code, from the harness's own fact block + the ME profile +
// (optionally) the refreshed context snapshot — never authored by the model. This is the
// "model proposes, code disposes" rule (agent-engine-architecture.md §0) applied to
// citations: there is physically NO path to a chip without a backing fact, which is what
// makes the "no false evidence" guarantee (ACCEPTANCE-CHANGE fallback-citation-integrity)
// hold by construction. A generic-fallback plan simply gets an empty chip list.

const dates = require('./dates');

// The T4 "context" tier of the planning bundle (ARCH-CHANGE §2, §4): a read-only view the
// prompt/composer see, assembled from the same state the plan's numbers come from.
// `asOf` is the planning date. Tenure is an age-of-relationship signal, so it must be
// measured against TODAY — not against the last progress event, which is null whenever the
// partner has recorded nothing in the current period and made every chip read "0-mo tenure".
function buildContextTier(me, progress, snapshot, asOf = null) {
  return {
    me_id: me ? me.id : null,
    as_of: asOf,
    geo_state: me ? me.geo_state || null : null,
    geo_city: me ? me.geo_city || null : null,
    tier: me ? me.tier || null : null,
    tenure_start: me ? me.tenure_start || null : null,
    latest_achievement_summary: firstNonEmpty([
      me && me.latest_achievement_summary,
      me && me.achievement_state,
      snapshot && snapshot.latest_achievement_summary,
    ]),
    awards: firstNonEmpty([me && me.awards, snapshot && snapshot.awards]),
    performance_trend_label: snapshot ? snapshot.performance_trend_label || null : null,
    progress_pct: progress ? progress.progress_pct : null,
    pace_status: progress ? progress.pace_status : null,
    trend: progress ? progress.trend || null : null,
    last_event_on: progress ? progress.last_event_on || null : null,
    context_refreshed_at: snapshot ? snapshot.context_refreshed_at || null : null,
  };
}

// The set of EvidenceChips that back this plan. Order = the order an operator reads them
// (performance first, then who the partner is). Every chip's `source` traces to a real row
// or a derived rollup; `delta` is only set when it is genuinely supportable (a prior reading
// exists), never fabricated (API-CONTRACT-CHANGE §1.1 delta note).
function buildEvidenceChips(context, progress) {
  const chips = [];

  // performance_trend — only when there is a real trend (a recorded reading).
  if (progress && progress.trend && progress.event_count >= 1) {
    const t = progress.trend;
    const hasPrior = progress.event_count >= 2;
    const delta = hasPrior ? formatDelta(t.last_delta, progress.unit) : null;
    chips.push({
      signal: 'performance_trend',
      glyph: '📈',
      label: trendLabel(t, delta),
      delta,
      source: { type: 'progress_event', id: t.last_event_id || null, as_of: progress.last_event_on || null },
    });
  }

  // pace_vs_target — the goal rollup (derived, so source.id is null).
  if (progress && progress.progress_pct != null) {
    chips.push({
      signal: 'pace_vs_target',
      glyph: '🎯',
      label: `${progress.progress_pct}% of target · pace ${progress.pace_status}`,
      delta: null,
      source: { type: 'goal', id: null, as_of: progress.current_period_end || null },
    });
  }

  // location.
  const place = context.geo_city || context.geo_state;
  if (place) {
    chips.push({
      signal: 'location',
      glyph: '📍',
      label: place,
      delta: null,
      source: { type: 'micro_entrepreneur', id: context.me_id, as_of: context.context_refreshed_at || null },
    });
  }

  // tier.
  if (context.tier) {
    chips.push({
      signal: 'tier',
      glyph: '🏅',
      label: `${titleCase(context.tier)} tier`,
      delta: null,
      source: { type: 'micro_entrepreneur', id: context.me_id, as_of: context.context_refreshed_at || null },
    });
  }

  // tenure.
  if (context.tenure_start) {
    const months = monthsSince(context.tenure_start, context.as_of || context.last_event_on);
    if (months != null) {
      chips.push({
        signal: 'tenure',
        glyph: '🗓',
        label: `${months}-mo tenure`,
        delta: null,
        source: { type: 'micro_entrepreneur', id: context.me_id, as_of: context.tenure_start },
      });
    }
  }

  // award — only a real, non-"none" achievement earns an award chip.
  const award = context.awards || context.latest_achievement_summary;
  if (award && !isNoneSentinel(award)) {
    chips.push({
      signal: 'award',
      glyph: '🏆',
      label: String(award),
      delta: null,
      source: { type: 'micro_entrepreneur', id: context.me_id, as_of: context.context_refreshed_at || null },
    });
  }

  return chips;
}

// The single signal that most directly drove the nudge's "Why" (one chip or null). Performance
// trend is the strongest driver when present; otherwise pace-vs-target. Never location/tier —
// those individualise the framing but do not, on their own, justify a nudge this cycle.
function dominantSignal(chips) {
  if (!chips || chips.length === 0) return null;
  return (
    chips.find((c) => c.signal === 'performance_trend') ||
    chips.find((c) => c.signal === 'pace_vs_target') ||
    null
  );
}

// ---- helpers -------------------------------------------------------------------------
function trendLabel(trend, delta) {
  if (trend.flat && trend.days_since_last_event != null && trend.days_since_last_event >= 3) {
    return `Flat trend · ${trend.days_since_last_event}d since last progress`;
  }
  if (delta) return `Progress trend ${delta}`;
  return 'Progress trend';
}

function formatDelta(lastDelta, unit) {
  const n = Number(lastDelta);
  if (!Number.isFinite(n) || n === 0) return null;
  const sign = n > 0 ? '+' : '-';
  const abs = Math.abs(n);
  if (unit === 'inr') return `${sign}₹${abs.toLocaleString('en-IN')}`;
  if (unit === 'percent') return `${sign}${abs}%`;
  return `${n > 0 ? '+' : ''}${n}`;
}

function monthsSince(startIso, asOfIso) {
  try {
    const ref = asOfIso || startIso;
    const days = dates.daysBetween(startIso, ref);
    if (!Number.isFinite(days) || days < 0) return null;
    return Math.max(0, Math.round(days / 30));
  } catch {
    return null;
  }
}

function isNoneSentinel(v) {
  const s = String(v).trim().toLowerCase();
  return s === '' || s === 'none' || s === 'none yet' || s === 'none_yet' || s === 'no awards';
}

function titleCase(s) {
  const str = String(s);
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function firstNonEmpty(vals) {
  for (const v of vals) if (v != null && v !== '') return v;
  return null;
}

module.exports = { buildContextTier, buildEvidenceChips, dominantSignal };
