'use strict';

// The planning harness — realizes planning-spec §1.3's 12 steps and
// agent-engine-architecture.md §3 for ONE (MicroEntrepreneur × Goal): assemble the
// read-only context bundle, run the park/proceed GATE in code (Ring A), invoke the
// reasoning layer only when proceeding, re-apply guardrails to its output (Ring B), run
// the factuality/tone validator (Ring C), then write a new versioned AgentPlan (+ Nudge).
// The model proposes; code disposes.

const dates = require('./domain/dates');
const progressLib = require('./domain/progress');
const channelsLib = require('./domain/channels');
const guardrails = require('./domain/guardrails');
const feedbackLib = require('./domain/feedback');
const completenessLib = require('./domain/completeness');
const evidenceLib = require('./domain/evidence');
const { evaluateGate } = require('./domain/gate');
const { computeEscalation } = require('./domain/escalation');
const { config: defaultConfig } = require('./config');
const validator = require('./reasoning/validator');
const { getProvider, ProviderNotConfiguredError, ProviderCallError } = require('./reasoning/providers');
const focusDigestRunner = require('../jobs/focusDigest/runner');
const { VARIANTS_BY_KEY, pickVariant } = require('../jobs/focusDigest/variants');
const ruralCommission = require('../jobs/ruralCommission/runner');
const inactivityControl = require('../jobs/inactivityControl/runner');

// The persisted provider selection key (mirrors settings/repository.js PROVIDER_KEY). The
// selection lives in the `app_setting` table, read through the db-bound `settings.get(key)`
// wrapper the wiring layer injects — NOT env (llm-provider-architecture.md §5, §7).
const PROVIDER_KEY = 'llm.provider';
const NOT_CONFIGURED_MSG = 'Connect an LLM provider in Settings';

function contentSignature(channel, what, why, cta) {
  return JSON.stringify([channel, what, why, cta]);
}

// SARA/Eric plan-preview override — per explicit user request 2026-08-27:
// "the goal you are making or replanning... has also to plan for the same
// [thing] SARA [does]... same planning and all will be in [the] plan." The
// real gap this closes: SARA (jobs/focusDigest) and Eric (jobs/
// ruralCommission) override the actual SEND content at send time
// (nudgeSender/whatsappTemplate.js#buildFocusDigestContent, emailTemplate.js
// #buildRuralCommissionContent) — but the Plan a human reviews BEFORE
// acknowledging was still built from the generic reasoning composer, so
// what got previewed and what actually got sent could be two different
// messages. This makes the PLAN's own what/why/cta match the real content
// too, for the exact same two real conditions (CSP's current DFS-scheme
// focus Goal; the real 'total-transactions' Goal inside a real month-start/
// month-end window) — every other Goal's plan is completely untouched.
//
// Real staleness note: `csp_focus_plan` is (re)computed by focusPlanner.js
// AFTER all of this ME's Goals are planned this same sweep (engine.js's
// drain() ordering), so this reads the PRIOR sweep's focus decision, not
// today's — acceptable for a preview (focus rarely flips daily), but the
// actual SEND later always uses the truly-current focus, which remains the
// sole source of truth for what really goes out. Never throws — a failure
// here silently falls back to the ordinary composed content rather than
// breaking planning for this Goal.
function buildPlanPreviewOverride(store, { goal, me, product, asOf }) {
  try {
    const focusPlan = store.getCurrentCspFocusPlan(me.id);

    // E.Y.E.S — checked FIRST: real inactivity (a CSP doing nothing at all)
    // outranks which scheme they're behind on. Same "carrier" Goal SARA
    // uses below when one exists (focusPlan.focus_goal_id), else this ME's
    // sole active Goal when focusPlanner.js never ran focus-selection for
    // them at all (fewer than 2 active goals). Mirrors nudgeSender/
    // emailTemplate.js#buildInactivityContent's real-send version exactly —
    // see that file for why this carrier rule exists.
    const isEyesCarrier =
      (focusPlan && focusPlan.focus_goal_id === goal.id) ||
      (!focusPlan &&
        store.db.prepare("SELECT COUNT(*) AS n FROM goal WHERE micro_entrepreneur_id = ? AND status = 'active' AND deleted_at IS NULL").get(me.id).n === 1);
    if (isEyesCarrier) {
      const checkpoint = inactivityControl.checkNewCheckpoint(store.db, me.id, new Date(`${asOf}T00:00:00Z`).getTime());
      if (checkpoint) {
        const { subject, text } = inactivityControl.buildInactivityEmail(me, checkpoint.daysInactive, checkpoint.checkpointDays);
        return {
          channel: 'email',
          what: text,
          why: `E.Y.E.S: ${checkpoint.daysInactive} real days inactive — crossed the ${checkpoint.checkpointDays}-day checkpoint.`,
          cta: 'आज ही कोई transaction करें।',
        };
      }
    }

    if (focusPlan && focusPlan.focus_goal_id === goal.id) {
      const schemeFocus = focusDigestRunner.extractSchemeFocus(focusDigestRunner.freshenConsidered(store.db, focusPlan.considered), focusPlan.focus_goal_id);
      if (schemeFocus) {
        const stats = focusDigestRunner.loadVariantStats(store.db, goal.business_id);
        const variant = VARIANTS_BY_KEY[pickVariant(stats)];
        const summary = focusDigestRunner.buildSchemeSummary(schemeFocus.dfsEntries, schemeFocus.focusEntry, variant, require('../org/summaryLines').forMessage(store.db, me.id));
        return {
          channel: 'whatsapp',
          what: summary,
          why: `SARA: ${me.full_name || 'this partner'}'s current DFS scheme focus — real numbers above.`,
          cta: 'ग्राहकों को आज इस स्कीम की जानकारी दें।',
        };
      }
    }

    if (product && product.external_ref === 'total-transactions') {
      const phase = ruralCommission.determinePhase(new Date(`${asOf}T00:00:00Z`));
      if (phase) {
        const loginGoal = store.db
          .prepare(
            `SELECT g.progress_value, g.target_value FROM goal g
             JOIN product_activity pa ON pa.id = g.product_activity_id
             WHERE pa.external_ref = 'login-days' AND g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL`
          )
          .get(me.id);
        if (loginGoal) {
          const eligible = loginGoal.progress_value >= loginGoal.target_value && goal.progress_value >= goal.target_value;
          const { subject, text } = ruralCommission.buildCommissionEmail(me, {
            loginDays: loginGoal.progress_value,
            loginTarget: loginGoal.target_value,
            txnCount: goal.progress_value,
            txnTarget: goal.target_value,
            eligible,
            phase,
          });
          return { channel: 'email', what: text, why: subject, cta: eligible ? 'बधाई हो!' : 'आज ही पूरा करें।' };
        }
      }
    }
  } catch (err) {
    console.error(`planner: SARA/Eric plan-preview override failed for goal=${goal.id} — falling back to composed content`, err);
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The fail-loud reasoning client (llm-provider-architecture.md §7). Routes ALL reasoning
// through the operator-selected provider resolved from persisted settings, and — the core
// behaviour change vs. the old reasoningClient.js — NEVER silently downgrades to templated
// prose on a missing key or a failed call:
//
//   • nothing selected / selected provider not configured → ProviderNotConfiguredError
//     (planner writes the plan `failed` with reason `provider_not_configured`; the API/UI
//     shows "Connect an LLM provider in Settings").
//   • configured provider, transient call failure → retry with backoff; on exhaustion
//     ProviderCallError (planner writes the plan `failed` with reason `reasoning_unavailable`).
//   • the deterministic/templated composer is reached ONLY when the operator explicitly
//     selects `offline`, or when no settings surface is wired at all (pure library/unit use).
//
// Shape-compatible with the engine/planner's `reasoning.planNudge(bundle)` contract, so no
// caller above the seam changes. `deps` = { config, settings, secrets } (settings/secrets are
// owned by the Settings track and injected by the wiring layer).
function createProviderReasoningClient(deps = {}) {
  const cfg = deps.config || defaultConfig;
  const settings = deps.settings && typeof deps.settings.get === 'function' ? deps.settings : null;
  const secrets = deps.secrets || null;
  const pdeps = { config: cfg, settings, secrets };
  const maxAttempts = Number.isFinite(deps.maxAttempts) ? deps.maxAttempts : 3;

  // Resolve the selected provider, failing loud when nothing usable is selected.
  function resolveProvider() {
    if (!settings) {
      // No provider-config surface is wired (library/unit harness). Use the explicit
      // deterministic provider — this is NOT a failure downgrade: a real, selected provider
      // that fails still throws below.
      return getProvider('offline', pdeps);
    }
    const selection = settings.get(PROVIDER_KEY);
    const provider = getProvider(selection, pdeps);
    if (!provider) throw new ProviderNotConfiguredError(selection || 'none', NOT_CONFIGURED_MSG);
    return provider;
  }

  async function composeOnce(bundle, opts) {
    const provider = resolveProvider(); // sync-throws ProviderNotConfiguredError if unselected
    let ok = true;
    try {
      ok = await provider.configured();
    } catch {
      ok = false;
    }
    if (!ok) throw new ProviderNotConfiguredError(provider.id, NOT_CONFIGURED_MSG);
    return provider.compose(bundle, opts); // throws ProviderCallError on a transient failure
  }

  // Retry only transient, retriable ProviderCallErrors (agent-engine-architecture.md §11).
  // A ProviderNotConfiguredError is terminal — never retried, never downgraded.
  async function composeWithRetry(bundle, opts) {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await composeOnce(bundle, opts);
      } catch (err) {
        if (err && err.code === 'provider_not_configured') throw err;
        const retriable = err && err.code === 'reasoning_unavailable' && err.retriable;
        if (retriable && attempt < maxAttempts) {
          lastErr = err;
          await sleep(50 * 2 ** (attempt - 1)); // 50ms, 100ms, ...
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  // Compose + validate with at most one repair turn (agent-engine-architecture.md §3, §6.3) —
  // identical loop to the retired reasoningClient.js, but fed by the fail-loud provider path.
  async function planNudge(bundle) {
    const draft = await composeWithRetry(bundle, {});
    if (!draft.proceed || !draft.nudge) {
      return { draft, validation: { ok: true, verdict: 'model_parked' } };
    }
    const validation = validator.validateNudge(draft.nudge, bundle.facts);
    if (!validation.ok) {
      const repaired = await composeWithRetry(bundle, { repairViolation: validation.violation });
      if (repaired && repaired.nudge) {
        const revalidation = validator.validateNudge(repaired.nudge, bundle.facts);
        if (revalidation.ok) return { draft: repaired, validation: revalidation, repaired: true };
        return { draft: repaired, validation: revalidation, repaired: true, unrecoverable: true };
      }
      return { draft, validation, unrecoverable: true };
    }
    return { draft, validation };
  }

  return { planNudge, composeOnce, mode: 'provider' };
}

function resolveReasoning(opts) {
  if (opts.reasoningClient) return opts.reasoningClient;
  return createProviderReasoningClient({ config: opts.config, settings: opts.settings, secrets: opts.secrets });
}

// Plan one goal. Returns a rich result (used by tests, the engine, and the review UI).
async function planGoal(store, goalId, opts = {}) {
  const cfg = opts.config || defaultConfig;
  const asOf = opts.asOf;
  dates.assertIsoDate(asOf, 'asOf');
  const reasoning = resolveReasoning(opts);
  const callApprovalBiz = opts.callApprovalBusinessIds instanceof Set ? opts.callApprovalBusinessIds : new Set();

  const goal = store.getGoal(goalId);
  if (!goal || goal.deleted_at) return { goalId, decision: 'skip', detail: 'goal not found' };
  const me = store.getMe(goal.micro_entrepreneur_id);
  const business = store.getBusiness(goal.business_id);
  const product = store.getProduct(goal.product_activity_id);
  if (!me || !business) return { goalId, decision: 'skip', detail: 'missing ME or Business' };

  const priorPlan = store.getCurrentPlan(goalId);

  // --- Steps 1–3: ingest + compute progress/pace/trend (harness, never the model) -------
  let progress;
  try {
    const events = store.listProgressEventsForGoal(goalId);
    progress = progressLib.computeGoalProgress(goal, events, asOf);
  } catch (err) {
    // e.g. mixed value_kind — a data error the operator must fix. Write a failed plan.
    return persistWithheld(store, {
      goal,
      me,
      business,
      status: 'failed',
      withheldReason: null,
      recommendedChannel: fallbackChannel(me),
      rationale: `Could not compute progress: ${err.message}`,
      asOf,
      priorPlan,
      cfg,
    });
  }

  // Keep the Goal's derived rollup maintained every cycle (data-model §2.2).
  store.updateGoalRollup(goalId, {
    current_period_start: progress.current_period_start,
    current_period_end: progress.current_period_end,
    progress_value: progress.progress_value,
    progress_pct: progress.progress_pct,
    pace_status: progress.pace_status,
    progress_updated_at: store._ts ? store._ts() : Date.parse(asOf),
  });

  // --- Step 1 (cont.): match operator feedback IN CODE, split hard vs soft --------------
  const allFeedback = store.listActiveFeedback({ businessId: goal.business_id });
  const matched = feedbackLib.matchFeedback(allFeedback, {
    goal,
    me,
    planId: priorPlan ? priorPlan.id : null,
    asOf,
  });
  const { hard, soft } = feedbackLib.splitDirectives(matched);
  const hardEffects = feedbackLib.deriveHardEffects(hard);
  const softEffects = feedbackLib.deriveSoftEffects(soft);

  // Channels that survive consent + business ceiling + contact + hard channel_restriction.
  const eligibleForContact = channelsLib.eligibleChannels(me, business, hardEffects.restrictedChannels);

  // --- Fatigue window (per-ME across all goals, planning-spec §4.1) ---------------------
  const windowDays = cfg.guardrails.frequencyWindowDays;
  const from = dates.addDays(asOf, -(windowDays - 1));
  const to = asOf;
  const cap = guardrails.resolveFrequencyCap(business, cfg);
  const priorNudges = priorPlan ? store.getNudgesForPlan(priorPlan.id) : [];
  const priorNudgesInWindow = priorNudges.filter(
    (n) => n.status !== 'withheld' && n.scheduled_for >= from && n.scheduled_for <= to
  );
  const rawCount = store.countMeNudgesInWindow(me.id, from, to);
  const effectiveCount = Math.max(0, rawCount - priorNudgesInWindow.length); // don't count the plan we're replacing

  const sendWindow = guardrails.computeSendWindow(me, business, cfg);

  // --- Context completeness (Feature 3) -------------------------------------------------
  // Read the refreshed context snapshot (if the refresh job has run) and compute the same
  // server-derived ContextCompleteness the Entities meter and Dashboard count use — one
  // number everywhere (ARCH-CHANGE §5). Freshness ≠ completeness: a stale-but-complete
  // profile still plans normally; only MISSING required fields can gate.
  const snapshot = typeof store.getContextSnapshot === 'function' ? store.getContextSnapshot(me.id) : null;
  const completeness = completenessLib.check(me, { progress, eligibleForContact, snapshot }, {
    threshold: cfg.contextRefresh ? cfg.contextRefresh.completeness.threshold : undefined,
  });
  const completenessPolicy = resolveCompletenessPolicy(business, cfg);

  // --- Step 4: the park/proceed GATE (Ring A) -------------------------------------------
  const gate = evaluateGate({
    goal,
    progress,
    me,
    business,
    eligibleForContact,
    fatigue: { count: effectiveCount, cap, windowDays },
    suppressDirective: hardEffects.suppressContact,
    sendWindow,
    completeness,
    completenessPolicy,
  });

  if (gate.decision === 'skip') {
    return { goalId, decision: 'skip', detail: gate.detail, progress };
  }
  if (gate.decision === 'park' || gate.decision === 'fail') {
    const res = persistWithheld(store, {
      goal,
      me,
      business,
      status: gate.decision === 'fail' ? 'failed' : 'parked',
      withheldReason: gate.withheldReason,
      recommendedChannel: eligibleForContact[0] || fallbackChannel(me),
      rationale: withheldRationale(gate, progress),
      asOf,
      priorPlan,
      cfg,
      plannedPeriodKey: progress.period_key,
    });
    if (gate.appliedFeedbackId) {
      store.linkAppliedFeedback(gate.appliedFeedbackId, res.plan.id);
      res.appliedFeedbackIds = [gate.appliedFeedbackId];
    }
    maybeReviseTarget(store, { goal, gate, progress, asOf });
    res.progress = progress;
    // A context-incomplete BLOCK carries the completeness snapshot so the review UI can render
    // the ContextGateBanner (named missing fields + meter) without a second computation.
    res.context_completeness = completeness;
    if (gate.withheldReason === 'context_incomplete') res.context_incomplete = true;
    return res;
  }

  // Generic-fallback (Business policy = 'generic' on a below-threshold profile): the gate let
  // this proceed, but the plan must be built from segment defaults with NO per-partner evidence.
  const genericFallback = Boolean(gate.genericFallback);

  // --- Steps 5–10: PROCEED. Route tier, pick channel, compose via reasoning layer -------
  const escalation = computeEscalation({
    goal,
    progress,
    productKind: product ? product.kind : 'product',
    priorPlan,
    priorityBias: softEffects.priorityBias,
  });

  const usedThisWindow = store.channelsUsedForGoalInWindow(goalId, from, to);
  for (const n of priorNudgesInWindow) usedThisWindow.delete(n.channel); // the plan we replace doesn't block rotation

  const priorNoMovement = Boolean(priorPlan) && progress.trend.flat && escalation.atRisk;
  const chosenChannel = channelsLib.selectChannel(eligibleForContact, {
    paceStatus: progress.pace_status,
    daysRemainingFraction: escalation.daysRemainingFraction,
    escalationDaysFraction: cfg.guardrails.escalationDaysFraction,
    priorNoMovement,
    urgencyRaised: escalation.channelEscalation || softEffects.priorityBias > 0,
    preferredChannel: me.preferred_channel,
    channelsUsedThisWindow: usedThisWindow,
  });

  const priorNudge = priorNudges.find((n) => n.status !== 'withheld') || null;

  // T4 context tier (Feature 2): the read-only partner-context view the composer/model see,
  // built from the SAME progress facts + ME profile + refreshed snapshot the plan's numbers
  // come from, so a cited signal can never disagree with the plan (ARCH-CHANGE §2, §4).
  const contextTier = evidenceLib.buildContextTier(me, progress, snapshot, asOf);

  const bundle = {
    facts: progress,
    goal,
    me,
    business,
    product,
    escalation,
    chosenChannel,
    eligibleChannels: eligibleForContact,
    restrictedChannels: hardEffects.restrictedChannels,
    sendWindow,
    soft: softEffects,
    hard: hardEffects,
    context: contextTier,
    genericFallback,
    completeness,
    policy: {
      preferred_channel: me.preferred_channel,
      preferred_language: me.preferred_language || business.default_locale,
      quiet_hours: guardrails.resolveQuietHours(me, business, cfg),
    },
    history: priorPlan
      ? {
          last_ack_version: priorPlan.acknowledged_version,
          last_channel: priorPlan.recommended_channel,
          last_why: priorNudge ? priorNudge.why : null,
          channels_used_this_window: [...usedThisWindow],
        }
      : { channels_used_this_window: [...usedThisWindow] },
  };

  // Route reasoning through the selected provider. A fail-loud outcome (no provider selected,
  // selected provider not configured, or the model call exhausted its retries) is written as a
  // `failed` plan with an explicit withheld_reason — NEVER silently downgraded to templated
  // prose (llm-provider-architecture.md §7; agent-engine-architecture.md §11).
  let reasoningResult;
  try {
    reasoningResult = await reasoning.planNudge(bundle);
  } catch (err) {
    if (err && err.code === 'provider_not_configured') {
      const res = persistWithheld(store, {
        goal,
        me,
        business,
        status: 'failed',
        withheldReason: 'provider_not_configured',
        recommendedChannel: chosenChannel || fallbackChannel(me),
        rationale: `${NOT_CONFIGURED_MSG}: no LLM provider is configured for agent reasoning.`,
        asOf,
        priorPlan,
        cfg,
        plannedPeriodKey: progress.period_key,
      });
      res.progress = progress;
      res.reasoning_error = { code: err.code, provider: err.providerId };
      return res;
    }
    if (err && err.code === 'reasoning_unavailable') {
      const res = persistWithheld(store, {
        goal,
        me,
        business,
        status: 'failed',
        withheldReason: 'reasoning_unavailable',
        recommendedChannel: chosenChannel || fallbackChannel(me),
        rationale: `Reasoning provider unavailable — the plan could not be composed this cycle (${err.message}).`,
        asOf,
        priorPlan,
        cfg,
        plannedPeriodKey: progress.period_key,
      });
      res.progress = progress;
      res.reasoning_error = { code: err.code, provider: err.providerId };
      return res;
    }
    throw err;
  }
  const { draft, validation, unrecoverable } = reasoningResult;

  // Model concluded no nudge is warranted → park (rare with the deterministic composer).
  if (!draft.proceed || !draft.nudge) {
    const res = persistWithheld(store, {
      goal,
      me,
      business,
      status: 'parked',
      withheldReason: 'goal_already_achieved',
      recommendedChannel: chosenChannel || fallbackChannel(me),
      rationale: draft.rationale || 'No nudge warranted this cycle.',
      asOf,
      priorPlan,
      cfg,
      plannedPeriodKey: progress.period_key,
    });
    res.progress = progress;
    return res;
  }

  if (unrecoverable) {
    const res = persistWithheld(store, {
      goal,
      me,
      business,
      status: 'failed',
      withheldReason: null,
      recommendedChannel: chosenChannel || fallbackChannel(me),
      rationale: `Plan failed validation (${validation.verdict}): ${validation.violation}`,
      asOf,
      priorPlan,
      cfg,
      plannedPeriodKey: progress.period_key,
    });
    res.progress = progress;
    return res;
  }

  const nudge = draft.nudge;

  // SARA/Eric plan-preview override — see buildPlanPreviewOverride's header.
  // Only overrides what/why/cta (and channel, since SARA is WhatsApp-only
  // and Eric is email-only by design); Ring B guardrails right below still
  // fully govern the final channel/frequency/quiet-hours outcome exactly as
  // for any other Goal.
  const specialContent = buildPlanPreviewOverride(store, { goal, me, product, asOf });
  if (specialContent) {
    nudge.what = specialContent.what;
    nudge.why = specialContent.why;
    nudge.cta = specialContent.cta;
    if (specialContent.channel) nudge.channel = specialContent.channel;
  }

  // --- Ring B: re-apply guardrails to the model's output (never trust it, §6.2) ---------
  // Channel eligibility: an out-of-set channel is overridden to the harness's in-set pick.
  if (!eligibleForContact.includes(nudge.channel)) {
    nudge.channel = chosenChannel || eligibleForContact[0];
  }
  // Quiet-hours clamp: the model's send_window is a hint, the harness clamps it.
  nudge.send_window = guardrails.clampSendWindow(nudge.send_window, sendWindow);
  // Call approval gate (planning-spec §4.4): a `call` in an approval-required Business is
  // held and excluded from the export until an operator approves it.
  const heldForApproval = nudge.channel === 'call' && (callApprovalBiz.has(business.id) || business.call_requires_approval);

  // --- Steps 11–12: version, diff vs last-acknowledged, assign status -------------------
  const newSig = contentSignature(nudge.channel, nudge.what, nudge.why, nudge.cta);
  const priorSig = priorNudge ? contentSignature(priorPlan.recommended_channel, priorNudge.what, priorNudge.why, priorNudge.cta) : null;
  const priorWasAcked = priorPlan && priorPlan.acknowledged_version != null;
  const unchangedSinceAck = priorWasAcked && priorSig === newSig;

  const status = unchangedSinceAck ? 'verified' : 'running';
  const isNewSinceReview = unchangedSinceAck ? 0 : 1;

  // Cited evidence (Feature 2). A GROUNDED plan carries the real context signals that drove
  // it; a GENERIC-fallback plan carries NONE — the "no false evidence" guarantee is enforced
  // here, in code, not left to the model (ACCEPTANCE-CHANGE fallback-citation-integrity).
  // The model may propose citations, but the authoritative, fact-backed list is code-built.
  const groundedIn = genericFallback ? [] : evidenceLib.buildEvidenceChips(contextTier, progress);
  const citedSignal = genericFallback ? null : evidenceLib.dominantSignal(groundedIn);

  // Ring C, ADVISORY (Feature 2, ARCH-CHANGE §4): if the model proposed its own citations,
  // flag any that don't trace to the <context> tier. This NEVER hard-fails a plan — the
  // persisted `groundedIn` above is code-built and fact-backed regardless — it only catches a
  // (future) LLM composer inventing a citation, and logs it for the operator (JOB-PIPELINE §5).
  if (!genericFallback && Array.isArray(draft.grounded_in) && draft.grounded_in.length) {
    const citeCheck = validator.checkCitations(draft.grounded_in, contextTier);
    for (const w of citeCheck.warnings) console.warn(`grounded: plan goal=${goalId} ${w} — flagged, not failed`);
  }

  const version = store.maxVersionForGoal(goalId) + 1;
  const plan = store.insertPlan({
    business_id: goal.business_id,
    goal_id: goal.id,
    micro_entrepreneur_id: me.id,
    version,
    status,
    planned_for: asOf,
    rationale: draft.rationale,
    recommended_channel: nudge.channel,
    nudge_count_in_window: effectiveCount + 1,
    is_new_since_review: isNewSinceReview,
    acknowledged_by: unchangedSinceAck ? priorPlan.acknowledged_by : null,
    acknowledged_at: unchangedSinceAck ? priorPlan.acknowledged_at : null,
    acknowledged_version: unchangedSinceAck ? version : null,
    last_planned_at: store._ts ? store._ts() : Date.parse(asOf),
    planned_period_key: progress.period_key,
    grounded_in: groundedIn,
    is_generic_fallback: genericFallback,
  });

  const nudgeRow = store.insertNudge({
    business_id: goal.business_id,
    agent_plan_id: plan.id,
    goal_id: goal.id,
    micro_entrepreneur_id: me.id,
    channel: nudge.channel,
    what: nudge.what,
    why: nudge.why,
    why_progress_event_id: nudge.why_progress_event_id || null,
    cta: nudge.cta,
    cta_link: nudge.cta_link || null,
    scheduled_for: asOf,
    send_window: nudge.send_window,
    priority: nudge.priority,
    language: nudge.language,
    status: 'planned',
    held_for_approval: heldForApproval,
    cited_signal: citedSignal,
  });

  if (priorPlan) store.supersedePlan(priorPlan.id, plan.id);

  // Forward audit trace: every matched directive that shaped this plan (planning-spec §3.3).
  const appliedFeedbackIds = matched.map((f) => f.id);
  for (const id of appliedFeedbackIds) store.linkAppliedFeedback(id, plan.id);

  return {
    goalId,
    decision: 'proceed',
    plan,
    nudge: nudgeRow,
    // Runtime-derived, NOT persisted (schema note §6.4): surfaced for the review UI/audit.
    success_criterion: nudge.success_criterion,
    considered_and_rejected: nudge.considered_and_rejected,
    heldForApproval,
    escalation,
    validation,
    progress,
    appliedFeedbackIds,
    // Context-grounded planning (Feature 2/3): the citations + generic flag + the completeness
    // snapshot as it was AT GENERATION (API-CONTRACT-CHANGE §4.2 context_completeness_at_generation).
    grounded_in: groundedIn,
    grounded_count: groundedIn.length,
    is_generic_fallback: genericFallback,
    cited_signal: citedSignal,
    context_completeness: completeness,
  };
}

// Per-Business block-vs-generic policy for a below-threshold profile. Defaults to the
// platform config ('off' — capability disabled, pre-rollout behaviour) and lets a Business
// row override via an optional `context_completeness_policy` column when the entities/settings
// track adds one. 'off' means the completeness check is computed for the UI but never gates.
function resolveCompletenessPolicy(business, cfg) {
  const configured = cfg && cfg.contextRefresh && cfg.contextRefresh.completeness && cfg.contextRefresh.completeness.policy;
  const fromBusiness = business && business.context_completeness_policy;
  const policy = fromBusiness || configured || 'off';
  return ['off', 'block', 'generic'].includes(policy) ? policy : 'off';
}

function fallbackChannel(me) {
  return me.preferred_channel || 'sms';
}

// A monthly Goal hit well before its period ends is a real signal the target
// itself may be set too low for this partner — not just a "good job" moment.
// Per explicit user request 2026-09-01 ("change the number"), this now
// actually revises the target (maybeReviseTarget below), not just a note in
// the rationale for a human to act on manually — see that function's own
// header for why a real revision is safe now (previously deferred per the
// [[future_goal_autonomy]] memory: goal.target_value is Sheet-Sync-owned,
// so an agent write to that SAME column would just get overwritten or fight
// the next sync — the real fix was a separate override column, not writing
// target_value directly).
const EARLY_ACHIEVEMENT_MIN_REMAINING_FRACTION = 0.3;

// The one real computation both earlyAchievementFlag (rationale text) and
// maybeReviseTarget (the actual revision) need — kept in one place so the
// revision logic never has to re-derive daysUsed/totalDays by parsing the
// rationale string back out (which is exactly the kind of regex-fragility
// this app already got burned by once — see sqliteDataStore.js's
// deriveWithheldReason header).
function computeEarlyAchievement(gate, progress) {
  if (gate.withheldReason !== 'goal_already_achieved') return null;
  if (progress.days_remaining == null || !progress.current_period_start || !progress.current_period_end) return null;
  const totalDays = dates.daysBetween(progress.current_period_start, progress.current_period_end);
  if (totalDays <= 0) return null;
  const daysUsed = totalDays - progress.days_remaining;
  if (daysUsed < 0 || progress.days_remaining / totalDays < EARLY_ACHIEVEMENT_MIN_REMAINING_FRACTION) return null;
  return { daysUsed, totalDays, daysRemaining: progress.days_remaining };
}

function earlyAchievementFlag(gate, progress) {
  const early = computeEarlyAchievement(gate, progress);
  if (!early) return '';
  return (
    ` Hit the target in just ${early.daysUsed} of ${early.totalDays} day(s) — ${early.daysRemaining} day(s) still left this` +
    ` period. Worth raising next period's target for this partner.`
  );
}

// 'YYYY-MM' -> the next calendar month's 'YYYY-MM' — plain string math, no
// Date object involved (avoids timezone-edge surprises for a value that's
// never actually a date, just a period key).
function nextMonthKey(periodKey) {
  const [y, m] = periodKey.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

// The real target revision, per explicit user request 2026-09-01 ("the CSP
// main agent can decide which target is to revise... push them for the
// revised target... change the number"): a flat +25% once a monthly Goal is
// confirmed hit early (computeEarlyAchievement above — same real check the
// rationale text already used, now acted on instead of just mentioned).
//
// Never touches `goal.target_value` itself — that stays exactly what Sheet
// Sync last wrote. Writes a separate override
// (goal.agent_target_value/agent_target_effective_period, migrations/0040)
// that domain/progress.js only applies once the Goal's current period
// actually reaches `effective_period_key` — so the period a partner just
// earned stays achieved; the higher bar only ever applies going forward.
// Sheet Sync clears this override itself the moment it detects a real new
// target from the sheet (jobs/sheetSync/runner.js) — the human's fresh
// intent always wins outright.
//
// Idempotent: `goal_target_revision`'s UNIQUE(goal_id, decided_period_key)
// means re-planning the same already-achieved Goal daily (the normal daily
// sweep) only ever revises it once per real period — insertGoalTargetRevision
// silently no-ops on a repeat.
const TARGET_REVISION_BUMP = 1.25;

function maybeReviseTarget(store, { goal, gate, progress, asOf }) {
  if (goal.goal_type !== 'monthly_recurring') return; // one_time goals have no "next period"
  const early = computeEarlyAchievement(gate, progress);
  if (!early) return;

  const decidedPeriodKey = progress.period_key;
  const effectivePeriodKey = nextMonthKey(decidedPeriodKey);
  const newTarget = Math.round(Number(goal.target_value) * TARGET_REVISION_BUMP);

  const inserted = store.insertGoalTargetRevision({
    business_id: goal.business_id,
    goal_id: goal.id,
    micro_entrepreneur_id: goal.micro_entrepreneur_id,
    decided_period_key: decidedPeriodKey,
    previous_target: goal.target_value,
    new_target: newTarget,
    effective_period_key: effectivePeriodKey,
    reason: `Hit target ${early.daysUsed} of ${early.totalDays} days into the period — real early overachievement.`,
    created_by: 'system:agent-sweep',
  });
  if (!inserted) return; // already revised for this Goal+period — a repeat daily sweep is a no-op

  store.setAgentTargetOverride(goal.id, { value: newTarget, effectivePeriod: effectivePeriodKey });
}

// Plain-English labels for the enum tokens this rationale otherwise embeds
// raw (e.g. 'missing_contact', 'at_risk') — the wording an operator with no
// context on this codebase's internal names should still be able to read.
const WITHHELD_REASON_LABEL = {
  fatigue_cap: 'too many nudges sent recently',
  no_consent: 'no consent on file',
  quiet_hours: 'outside allowed send hours',
  goal_already_achieved: 'target already met',
  operator_suppressed: 'paused by an operator',
  missing_contact: 'no way to reach this partner',
  context_incomplete: 'missing required info',
};
const PACE_STATUS_LABEL = {
  on_track: 'on track',
  at_risk: 'at risk',
  achieved: 'achieved',
  missed: 'missed',
};

function withheldRationale(gate, progress) {
  const reasonLabel = WITHHELD_REASON_LABEL[gate.withheldReason] || gate.withheldReason;
  const paceLabel = PACE_STATUS_LABEL[progress.pace_status] || progress.pace_status;
  const base = `${gate.decision === 'fail' ? 'Failed' : 'Paused'} — ${reasonLabel}: ${gate.detail}.`;
  const ctx = ` ${progress.progress_pct}% of target, pace ${paceLabel}, ${progress.days_remaining} day(s) left.`;
  // Real bug found 2026-08-31: ports/sqliteDataStore.js's attachDerived() best-effort
  // re-derives `withheld_reason` back out of this string (agent_plan has no column for
  // it — see that file's own header) by matching a "(<token>)" pattern — but nothing
  // here ever wrote one, so every real parked/failed plan's API response silently came
  // back with `withheld_reason: null`, and every UI branch keyed on it (NudgeBlock,
  // RationaleCard, NextActionBanner) never fired. This trailing token is exactly what
  // that regex expects; it's appended after all reader-facing text, never in front of it.
  return base + ctx + earlyAchievementFlag(gate, progress) + ` (${gate.withheldReason})`;
}

// Write a parked/failed plan (no model call, no Nudge — surfaces in the export's
// ## Withheld from the plan itself).
function persistWithheld(store, ctx) {
  const { goal, me, status, withheldReason, recommendedChannel, rationale, asOf, priorPlan, plannedPeriodKey } = ctx;
  const changed = !priorPlan || priorPlan.status !== status || priorPlan.withheld_reason !== withheldReason;
  const version = store.maxVersionForGoal(goal.id) + 1;
  const plan = store.insertPlan({
    business_id: goal.business_id,
    goal_id: goal.id,
    micro_entrepreneur_id: me.id,
    version,
    status,
    planned_for: asOf,
    rationale,
    recommended_channel: recommendedChannel,
    nudge_count_in_window: 0,
    is_new_since_review: changed ? 1 : priorPlan.is_new_since_review,
    last_planned_at: store._ts ? store._ts() : Date.parse(asOf),
    planned_period_key: plannedPeriodKey || null,
    withheld_reason: withheldReason,
  });
  if (priorPlan) store.supersedePlan(priorPlan.id, plan.id);
  return { goalId: goal.id, decision: status, plan, nudge: null, withheldReason };
}

module.exports = { planGoal, contentSignature, createProviderReasoningClient };
