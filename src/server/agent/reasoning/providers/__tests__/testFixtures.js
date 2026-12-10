'use strict';

// Shared test fixtures for the provider adapter tests. Not a *.test.js so the runner ignores
// it. Builds a realistic PlanningContextBundle (agent-engine-architecture.md §2) rich enough
// for both the prompt builders and the deterministic localComposer (offline adapter).

function makeBundle(overrides = {}) {
  const bundle = {
    facts: {
      metric: 'txn_value',
      unit: 'inr',
      progress_value: 60000,
      target_value: 100000,
      progress_pct: 60,
      gap_to_target: 40000,
      pace_status: 'at_risk',
      days_remaining: 8,
      period: '2026-07',
      goal_type: 'monthly_recurring',
      trend_delta: 'up ₹5,000 vs last week',
      last_event_on: '2026-07-24',
      current_period_end: '2026-07-31',
      trend: { flat: false, last_event_id: 'evt_123' },
    },
    business: { tone_policy: 'financial_strict', default_locale: 'en-IN' },
    goal: { title: 'Monthly txn target', priority: 'normal', goal_type: 'monthly_recurring' },
    product: { name: 'Aadhaar Pay', kind: 'transaction', cta_link: 'https://app.local/txn' },
    policy: { preferred_channel: 'whatsapp', preferred_language: 'en-IN' },
    eligibleChannels: ['sms', 'whatsapp'],
    restrictedChannels: new Set(),
    chosenChannel: 'whatsapp',
    sendWindow: { earliest: '09:00', latest: '20:00', tz: 'Asia/Kolkata' },
    history: {},
    soft: { directives: [], tone: [] },
    hard: { directives: [] },
    escalation: { tier: 'planner', model: 'claude-opus-4-8', level: 'at_risk', atRisk: true, compliance: false },
  };
  return { ...bundle, ...overrides };
}

// A well-formed emit_plan tool input, as a real model would return it.
function makeToolInput() {
  return {
    proceed: true,
    rationale: 'The seller is ₹40,000 short of the ₹100,000 monthly target with 8 days left.',
    nudge: {
      channel: 'whatsapp',
      what: "You're ₹40,000 short of this month's ₹100,000 target with 8 days left.",
      why: 'Monthly transaction value is ₹60,000 (60% of target).',
      cta: 'Complete a few more Aadhaar Pay transactions today.',
      priority: 'high',
      language: 'en-IN',
      success_criterion: { metric: 'txn_value', target_delta: 40000, by: 'goal_period_end' },
      considered_and_rejected: ['sms: lower fit than whatsapp this cycle'],
    },
  };
}

// A fake secret store matching the { has, get } interface the adapters consume.
function fakeSecrets(records = {}) {
  const store = { ...records };
  return {
    has: (k) => Object.prototype.hasOwnProperty.call(store, k) && Boolean(store[k]),
    get: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    set: (k, v) => {
      store[k] = v;
    },
    delete: (k) => {
      delete store[k];
    },
  };
}

// A fake non-secret settings store matching the { get } interface.
function fakeSettings(records = {}) {
  const store = { ...records };
  return { get: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null) };
}

const testConfig = {
  models: { planner: 'claude-opus-4-8', default: 'claude-sonnet-5', validator: 'claude-haiku-4-5-20251001' },
  anthropicBaseUrl: 'https://api.anthropic.com',
};

module.exports = { makeBundle, makeToolInput, fakeSecrets, fakeSettings, testConfig };
