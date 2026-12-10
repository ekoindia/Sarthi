'use strict';

// Shared builders for the agent-engine tests. Every field the InMemoryDataStore / planner
// reads is given a sensible default so a test only overrides what it is exercising.

const { InMemoryDataStore } = require('../ports/dataStore');

function business(over = {}) {
  return {
    id: 'B1',
    external_ref: 'BIZ-AEPS',
    name: 'AEPS Bharat',
    default_locale: 'hi-IN',
    default_timezone: 'Asia/Kolkata',
    default_channels_allowed: ['sms', 'whatsapp', 'email', 'call'],
    nudge_frequency_cap: 3,
    call_requires_approval: false,
    ...over,
  };
}

function me(over = {}) {
  return {
    id: 'M1',
    external_ref: 'ME-AEPS-10293',
    business_id: 'B1',
    full_name: 'Rekha Sharma',
    phone_e164: '+919000000001',
    email: 'rekha@example.in',
    preferred_language: 'hi-IN',
    preferred_channel: null,
    sms_opt_in: true,
    whatsapp_opt_in: true,
    email_opt_in: true,
    call_opt_in: false,
    tier: 'gold',
    quiet_hours: null,
    ...over,
  };
}

function product(over = {}) {
  return { id: 'P1', business_id: 'B1', name: 'AePS cash-out', kind: 'product', ...over };
}

function monthlyGoal(over = {}) {
  return {
    id: 'G-AEPS-88',
    external_ref: 'G-AEPS-88',
    business_id: 'B1',
    micro_entrepreneur_id: 'M1',
    product_activity_id: 'P1',
    title: 'August AePS GTV',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    unit: 'inr',
    direction: 'increase',
    target_value: 50000,
    baseline_value: 0,
    priority: 'high',
    status: 'active',
    period_anchor_day: 1,
    starts_on: '2026-08-01',
    current_period_end: '2026-08-31',
    ...over,
  };
}

function oneTimeGoal(over = {}) {
  return {
    id: 'G-KYC-5',
    external_ref: 'G-KYC-5',
    business_id: 'B1',
    micro_entrepreneur_id: 'M1',
    product_activity_id: 'P2',
    title: 'KYC document submission',
    goal_type: 'one_time',
    metric: 'doc_submitted',
    unit: 'count',
    direction: 'increase',
    target_value: 2,
    baseline_value: 0,
    priority: 'normal',
    status: 'active',
    starts_on: '2026-08-01',
    due_date: '2026-08-18',
    ...over,
  };
}

function progressEvent(over = {}) {
  return {
    id: 'PE1',
    goal_id: 'G-AEPS-88',
    micro_entrepreneur_id: 'M1',
    business_id: 'B1',
    occurred_on: '2026-08-11',
    value: 48000,
    value_kind: 'absolute',
    period_key: '2026-08',
    ...over,
  };
}

// A store seeded with one business + one ME; goals/events/products added per test.
function seededStore(opts = {}) {
  const store = new InMemoryDataStore();
  store.putBusiness(business(opts.business));
  store.putMe(me(opts.me));
  store.putProduct(product());
  store.putProduct(product({ id: 'P2', name: 'KYC docs', kind: 'activity' }));
  return store;
}

module.exports = {
  business,
  me,
  product,
  monthlyGoal,
  oneTimeGoal,
  progressEvent,
  seededStore,
};
