'use strict';

// Assembles one day's plan across ALL entrepreneurs into the input the bulk-io track's
// `buildDailyPlanMarkdown` renders (planning-spec §5.2). This is the engine's half of the
// export contract: the engine owns *which* nudges are eligible and *how they group*; the
// bulk-io module owns the fixed document shape (its own note: "Rendering of the Nudge/plan
// content is owned by the agent-planning track; this module only owns the document's
// fixed shape"). Inclusion filter (§5.2 step 2): a Nudge is included only if its owning
// AgentPlan is `verified`/`running` AND it is not held by the Call-approval guardrail;
// `parked`/`failed` plans and held Calls surface only in `## Withheld`.

const { CHANNEL_CONTACT_FIELD } = require('../domain/enums');

// The specific contact value the Comms Platform needs to execute the send/call — never a
// reference back to this platform (functional-spec §8.3, §8.5 AC2).
function contactFor(me, channel) {
  const field = CHANNEL_CONTACT_FIELD[channel];
  return field ? me[field] || null : null;
}

function parseSendWindow(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function assembleDailyPlan(store, opts) {
  const { planDate, scope = 'platform', businessId = null } = opts;
  const plans = store.listCurrentPlansForDate(planDate, { businessId: businessId || undefined });

  const includedByMe = new Map(); // meId -> { me, business, goalsRef:Map, nudges:[] }
  const withheld = [];
  const includedNudgeIds = [];

  for (const plan of plans) {
    const goal = store.getGoal(plan.goal_id);
    const me = store.getMe(plan.micro_entrepreneur_id);
    const business = store.getBusiness(plan.business_id);
    if (!goal || !me || !business) continue;

    // CC5: a Business/ME/Goal that has gone Inactive/Paused/terminal since the plan was
    // generated is excluded from the export at assembly time, consistent with the
    // dashboard/review-queue view at the same moment — a live plan status is not enough
    // if the object it's for no longer is.
    if (
      (business.status && business.status !== 'active') ||
      (me.status && me.status !== 'active') ||
      (goal.status && goal.status !== 'active')
    ) {
      continue;
    }

    if (plan.status === 'parked' || plan.status === 'failed') {
      withheld.push({
        meName: me.full_name,
        meRef: me.external_ref,
        goalRef: goal.external_ref,
        channel: plan.recommended_channel,
        reason: plan.withheld_reason || (plan.status === 'failed' ? 'failed' : 'parked'),
      });
      continue;
    }

    // verified / running → include its non-withheld, non-held nudges
    const nudges = store.getNudgesForPlan(plan.id).filter((n) => n.status !== 'withheld');
    for (const n of nudges) {
      if (n.held_for_approval) {
        withheld.push({
          meName: me.full_name,
          meRef: me.external_ref,
          goalRef: goal.external_ref,
          channel: n.channel,
          reason: 'awaiting_call_approval',
        });
        continue;
      }
      let entry = includedByMe.get(me.id);
      if (!entry) {
        entry = { me, business, goalsRef: new Map(), nudges: [] };
        includedByMe.set(me.id, entry);
      }
      entry.goalsRef.set(goal.external_ref, goal.goal_type);
      entry.nudges.push({
        id: n.id,
        goalRef: goal.external_ref,
        planStatus: plan.status,
        channel: n.channel,
        contact: contactFor(me, n.channel),
        priority: n.priority,
        language: n.language,
        what: n.what,
        why: n.why,
        cta: n.cta,
        ctaLink: n.cta_link || null,
        sendWindow: parseSendWindow(n.send_window),
      });
      includedNudgeIds.push(n.id);
    }
  }

  // Stable ordering: entrepreneurs by external_ref, nudges by goal ref.
  const entrepreneurs = [...includedByMe.values()]
    .sort((a, b) => a.me.external_ref.localeCompare(b.me.external_ref))
    .map((entry) => ({
      fullName: entry.me.full_name,
      externalRef: entry.me.external_ref,
      business: entry.business.name,
      preferredLanguage: entry.me.preferred_language || entry.business.default_locale,
      goalsReferenced: [...entry.goalsRef.entries()].map(([ref, type]) => ({ ref, type })),
      nudges: entry.nudges.sort((x, y) => x.goalRef.localeCompare(y.goalRef)),
    }));

  withheld.sort((a, b) => a.meRef.localeCompare(b.meRef) || a.goalRef.localeCompare(b.goalRef));

  return { entrepreneurs, withheld, includedNudgeIds, scope, planDate, businessId };
}

module.exports = { assembleDailyPlan, parseSendWindow };
