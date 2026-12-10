'use strict';

// "Nudge the agent" — matching AgentFeedback to a goal's scope (in code, step 1 of the
// pipeline — never the model, agent-engine-architecture.md §7) and splitting hard
// directives (applied Ring A, before the model) from soft ones (passed to the composer).

const dates = require('./dates');
const { HARD_DIRECTIVES } = require('./enums');

// Segment keys an ME belongs to, using a `facet:value` convention so a segment-scoped
// directive can target a tier/geo/tag slice (planning-spec §3.1).
function segmentKeysForMe(me) {
  const keys = [];
  if (me.tier) keys.push(`tier:${me.tier}`);
  if (me.geo_state) keys.push(`geo_state:${me.geo_state}`);
  if (me.geo_city) keys.push(`geo_city:${me.geo_city}`);
  for (const t of me.tags || []) keys.push(`tag:${t}`);
  return keys;
}

function isActiveOn(fb, asOf) {
  if (fb.status !== 'active') return false;
  if (fb.effective_from && dates.isAfter(fb.effective_from, asOf)) return false;
  if (fb.effective_until && dates.isAfter(asOf, fb.effective_until)) return false;
  return true;
}

// Does a directive apply to this exact (plan, goal, ME)? `planId` is the plan being
// (re)planned this cycle (for plan-scoped directives).
function matchesScope(fb, { goal, me, planId }) {
  switch (fb.scope) {
    case 'global':
      return true;
    case 'micro_entrepreneur':
      return fb.micro_entrepreneur_id === me.id;
    case 'goal':
      return fb.goal_id === goal.id;
    case 'plan':
      return planId != null && fb.agent_plan_id === planId;
    case 'segment':
      return segmentKeysForMe(me).includes(fb.segment_key);
    default:
      return false;
  }
}

// All active, in-window, in-scope directives for this goal this cycle.
function matchFeedback(allFeedback, { goal, me, planId, asOf }) {
  return allFeedback.filter(
    (fb) => fb.business_id === goal.business_id && isActiveOn(fb, asOf) && matchesScope(fb, { goal, me, planId })
  );
}

function splitDirectives(matched) {
  const hard = matched.filter((f) => HARD_DIRECTIVES.includes(f.directive_type));
  const soft = matched.filter((f) => !HARD_DIRECTIVES.includes(f.directive_type));
  return { hard, soft };
}

// From hard directives, derive the channels to strip and whether contact is suppressed.
// A channel_restriction names channels in its instruction (any of sms/whatsapp/email/call
// mentioned) — a lightweight, deterministic parse of the operator's text.
const ALL_CHANNELS = ['sms', 'whatsapp', 'email', 'call'];
function deriveHardEffects(hardDirectives) {
  const restrictedChannels = new Set();
  let suppressContact = null; // the directive that suppresses, for audit
  const appliedChannelRestrictions = []; // for the rationale's forward-audit trail (§3.3)
  for (const d of hardDirectives) {
    if (d.directive_type === 'suppress_contact') {
      suppressContact = d;
    } else if (d.directive_type === 'channel_restriction') {
      const text = String(d.instruction || '').toLowerCase();
      for (const ch of ALL_CHANNELS) {
        if (text.includes(ch) || (ch === 'call' && /\bcalls?\b/.test(text))) {
          restrictedChannels.add(ch);
        }
      }
      appliedChannelRestrictions.push(d);
    }
  }
  return { restrictedChannels, suppressContact, directives: appliedChannelRestrictions };
}

// Soft directives → composition hints the local composer / model prompt honor.
function deriveSoftEffects(softDirectives) {
  const hints = { tone: [], priorityBias: 0, other: [], directives: softDirectives };
  for (const d of softDirectives) {
    if (d.directive_type === 'tone') hints.tone.push(d.instruction);
    else if (d.directive_type === 'priority_change') {
      hints.priorityBias += /reduce|lower|de-?prioriti|less/i.test(d.instruction) ? -1 : 1;
      hints.other.push(d.instruction);
    } else hints.other.push(d.instruction);
  }
  return hints;
}

module.exports = {
  segmentKeysForMe,
  isActiveOn,
  matchesScope,
  matchFeedback,
  splitDirectives,
  deriveHardEffects,
  deriveSoftEffects,
};
