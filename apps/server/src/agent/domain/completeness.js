'use strict';

// The context-completeness check (Feature 3, ARCH-CHANGE §5; API-CONTRACT-CHANGE §1.3-§1.4).
// ONE pure function set, reused by the planning gate, the Entities completeness meter, and
// the Dashboard "Blocked on incomplete context" count so all three surfaces agree on a
// single server-derived number (clients never recompute it).
//
// The 8 required fields and the 6-of-8 pass threshold with two HARD-required fields
// (contactable_channel, current_progress_reading) come from PRD §1.1 verbatim. Presence is
// derived from the ME profile + this cycle's computed progress facts (+ a persisted context
// snapshot when one exists), so a fresh checkout with an empty snapshot table still yields a
// correct, live completeness reading — nothing is fabricated.

// §1.3 enum — ordered exactly as listed there (stable order for the UI's missing-field list).
const REQUIRED_CONTEXT_FIELDS = [
  { key: 'contactable_channel', hard: true, label: 'Consented, contactable channel' },
  { key: 'location', hard: false, label: 'Location (state or city)' },
  { key: 'tier', hard: false, label: 'Tier' },
  { key: 'tenure_start', hard: false, label: 'Tenure start date' },
  { key: 'current_progress_reading', hard: true, label: 'Current progress reading' },
  { key: 'prior_progress_reading', hard: false, label: 'Prior progress reading (for trend)' },
  { key: 'achievement_state', hard: false, label: "Achievement / award state (incl. explicit 'none yet')" },
  { key: 'channel_preference_or_quiet_hours', hard: false, label: 'Preferred channel or quiet hours' },
];

const TOTAL_FIELDS = REQUIRED_CONTEXT_FIELDS.length; // 8
const PASS_THRESHOLD = 6; // 6 of 8 (PRD §1.1)

// Which of the 8 fields are populated, given the ME profile + this cycle's progress facts
// (+ optional persisted snapshot). Returns a Set of field keys that are present.
//   ctx: { progress?, eligibleForContact?: string[], snapshot?: row }
function derivePresence(me, ctx = {}) {
  const present = new Set();
  const progress = ctx.progress || null;
  const snapshot = ctx.snapshot || null;
  const eligible = ctx.eligibleForContact || null;

  // 1. contactable_channel (HARD) — a consented, business-allowed, contactable channel.
  // Prefer the harness-computed eligibility set (consent + business ceiling + contact);
  // fall back to a raw opt-in scan when it wasn't supplied.
  if (Array.isArray(eligible) ? eligible.length > 0 : hasAnyOptIn(me)) {
    present.add('contactable_channel');
  }

  // 2. location — state or city.
  if (me && (me.geo_state || me.geo_city)) present.add('location');

  // 3. tier.
  if (me && me.tier) present.add('tier');

  // 4. tenure_start.
  if (me && me.tenure_start) present.add('tenure_start');

  // 5. current_progress_reading (HARD) — at least one real reading this period, or a
  // persisted snapshot reading.
  const eventCount = progress ? Number(progress.event_count || 0) : 0;
  if (eventCount >= 1 || (snapshot && snapshot.current_progress_reading != null)) {
    present.add('current_progress_reading');
  }

  // 6. prior_progress_reading — a second reading (needed for a real trend).
  if (eventCount >= 2 || (snapshot && snapshot.prior_progress_reading != null)) {
    present.add('prior_progress_reading');
  }

  // 7. achievement_state — an achievement/award rollup, INCLUDING an explicit "none yet"
  // (PRD §1.1 edge case: an explicit empty state counts as populated, ACCEPTANCE §AC3.4a).
  if (hasAchievementState(me, snapshot)) present.add('achievement_state');

  // 8. channel_preference_or_quiet_hours.
  if (me && (me.preferred_channel || me.quiet_hours)) {
    present.add('channel_preference_or_quiet_hours');
  }

  return present;
}

function hasAnyOptIn(me) {
  if (!me) return false;
  return Boolean(me.sms_opt_in || me.whatsapp_opt_in || me.email_opt_in || me.call_opt_in);
}

// Achievement/award state, from the profile or a refreshed snapshot. An explicit sentinel
// ('none', 'none_yet', empty-but-present marker) satisfies the field — the check is
// "do we KNOW the state" not "does the partner have an award".
function hasAchievementState(me, snapshot) {
  const vals = [
    me && me.achievement_state,
    me && me.latest_achievement_summary,
    me && me.awards,
    snapshot && snapshot.latest_achievement_summary,
    snapshot && snapshot.awards,
  ];
  return vals.some((v) => v != null && v !== '');
}

// Score a presence Set against the required-field spec.
// Returns the ContextCompleteness object (API-CONTRACT-CHANGE §1.4) plus `hard_missing`
// (the hard-required fields still absent — surfaced so the gate can report why a partner is
// blocked even when the 6/8 count would otherwise pass).
function evaluate(presentSet, opts = {}) {
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : PASS_THRESHOLD;
  const present = presentSet instanceof Set ? presentSet : new Set(presentSet || []);
  let score = 0;
  const missing = [];
  const hardMissing = [];
  for (const f of REQUIRED_CONTEXT_FIELDS) {
    if (present.has(f.key)) {
      score += 1;
    } else {
      missing.push(f.key);
      if (f.hard) hardMissing.push(f.key);
    }
  }
  const complete = score >= threshold && hardMissing.length === 0;
  return { complete, score, total: TOTAL_FIELDS, missing_fields: missing, hard_missing: hardMissing };
}

// Convenience: ME profile + progress facts → ContextCompleteness in one call. This is the
// single entry point the gate and the read surfaces (entities meter, dashboard count) call
// so the number is identical everywhere.
function check(me, ctx = {}, opts = {}) {
  return evaluate(derivePresence(me, ctx), opts);
}

// UI label for a field key (Entities missing-field list, DESIGN-CHANGE §6.3).
function labelFor(key) {
  const f = REQUIRED_CONTEXT_FIELDS.find((x) => x.key === key);
  return f ? f.label : key;
}

module.exports = {
  REQUIRED_CONTEXT_FIELDS,
  TOTAL_FIELDS,
  PASS_THRESHOLD,
  derivePresence,
  evaluate,
  check,
  labelFor,
};
