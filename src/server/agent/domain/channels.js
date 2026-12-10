'use strict';

// Channel eligibility (Ring A pre-filter) and selection policy (planning-spec §1.4).
// The harness computes `eligibleChannels` BEFORE the model runs; the model can only
// choose within that set, never widen it (agent-engine-architecture.md §2, §6.2).

const { CHANNEL_INTRUSION_ORDER, CHANNEL_CONTACT_FIELD } = require('./enums');

function parseChannelsAllowed(business) {
  const raw = business.default_channels_allowed;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    } catch {
      /* fall through */
    }
  }
  return CHANNEL_INTRUSION_ORDER.slice();
}

function hasContact(me, channel) {
  const field = CHANNEL_CONTACT_FIELD[channel];
  return Boolean(me[field]);
}

function isConsented(me, channel) {
  return me[`${channel}_opt_in`] === true || me[`${channel}_opt_in`] === 1;
}

// The pre-vetted set: consented AND business-allowed AND contactable AND not removed by
// an active channel_restriction directive. Returns channels in intrusion order.
// `restrictedChannels` is the set stripped by hard feedback (feedback.js).
function eligibleChannels(me, business, restrictedChannels = new Set()) {
  const allowed = new Set(parseChannelsAllowed(business));
  return CHANNEL_INTRUSION_ORDER.filter(
    (ch) =>
      allowed.has(ch) &&
      isConsented(me, ch) &&
      hasContact(me, ch) &&
      !restrictedChannels.has(ch)
  );
}

// Select the channel for a proceeding plan (planning-spec §1.4). Least intrusive channel
// that is eligible and not already used this fatigue window; escalate up the order only
// under the stated conditions.
//   ctx: { paceStatus, daysRemainingFraction, priorNoMovement, urgencyRaised,
//          preferredChannel, channelsUsedThisWindow: Set }
function selectChannel(eligible, ctx) {
  if (eligible.length === 0) return null;
  const used = ctx.channelsUsedThisWindow || new Set();
  const fresh = eligible.filter((ch) => !used.has(ch));
  const pool = fresh.length > 0 ? fresh : eligible; // reuse if everything's been tried

  const shortTime =
    typeof ctx.daysRemainingFraction === 'number' &&
    ctx.daysRemainingFraction <= (ctx.escalationDaysFraction || 0.2);
  const atRisk = ctx.paceStatus === 'at_risk' || ctx.paceStatus === 'missed';
  const mayEscalate = (atRisk && shortTime) || ctx.priorNoMovement || ctx.urgencyRaised;

  // Preferred channel wins when eligible AND (not escalating past it) — a partner who
  // prefers a channel gets it for routine nudges, but escalation ordering still applies.
  if (ctx.preferredChannel && pool.includes(ctx.preferredChannel) && !mayEscalate) {
    return ctx.preferredChannel;
  }

  const ordered = pool.slice(); // already intrusion-ordered
  if (!mayEscalate) {
    // Routine: least intrusive available.
    return ctx.preferredChannel && eligible.includes(ctx.preferredChannel)
      ? ctx.preferredChannel
      : ordered[0];
  }
  // Escalating: step UP the intrusion ladder by one level from the least-intrusive fresh
  // channel (planning-spec §1.4 "escalating up the list" — worked example 7.1 lands on
  // WhatsApp, one step above SMS, for an at_risk goal, not on the most intrusive channel).
  // `call` is never a default even here — it stays reserved for §4.4's escalation-only,
  // preferred/opt-in path and is only returned when it is the sole eligible channel.
  const nonCall = ordered.filter((ch) => ch !== 'call');
  if (nonCall.length > 0) return nonCall[Math.min(1, nonCall.length - 1)];
  return ordered[ordered.length - 1]; // only call remains and is eligible
}

module.exports = {
  eligibleChannels,
  selectChannel,
  parseChannelsAllowed,
  isConsented,
  hasContact,
};
