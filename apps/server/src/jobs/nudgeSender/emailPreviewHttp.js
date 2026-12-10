'use strict';

// Read-only preview of the 5 email shapes emailTemplate.js can produce — for
// the Settings → Message Templates screen, so an operator can see exactly
// what a real CSP receives without needing a live send. There is no stored
// "email template" row (unlike whatsapp_template — these are generated code,
// not data), so this renders each shape once, off fixed representative
// sample facts, rather than listing anything from the database.

const { buildEmailContent } = require('./emailTemplate');
const { isAdminOwn, isOperator } = require('../../entities/whatsappTemplates/auth');

const BASE_PATH = '/api/v1/email-template-previews';

const SAMPLE_ME = { full_name: 'Ramesh' };
const SAMPLE_PRODUCT = { name: 'PMJDY खाता खोलना', kind: 'product' };
const SAMPLE_NUDGE = { cta: 'आज ही 2 और ट्रांज़ैक्शन पूरे करें' };

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const SAMPLES = [
  {
    shape: 'monthly_progress',
    input: {
      me: SAMPLE_ME,
      product: SAMPLE_PRODUCT,
      nudge: SAMPLE_NUDGE,
      focusPlan: null,
      goal: {
        id: 'sample-1',
        goal_type: 'monthly_recurring',
        pace_status: 'at_risk',
        progress_pct: 60,
        progress_value: 3,
        target_value: 5,
        unit: 'count',
        current_period_end: futureDate(12),
      },
    },
  },
  {
    shape: 'slab_incentive',
    input: {
      me: SAMPLE_ME,
      product: SAMPLE_PRODUCT,
      nudge: SAMPLE_NUDGE,
      goal: {
        id: 'sample-2',
        goal_type: 'monthly_recurring',
        pace_status: 'at_risk',
        progress_pct: 60,
        progress_value: 3,
        target_value: 5,
        unit: 'count',
        current_period_end: futureDate(12),
      },
      focusPlan: {
        focus_goal_id: 'sample-2',
        focus_reason: 'slab_unlock',
        rationale:
          'APY is 2 short of the Slab-1 threshold — closing that gap unlocks a ₹1,200/month DFS incentive (3 of 4 products already qualify).',
      },
    },
  },
  {
    shape: 'achieved',
    input: {
      me: SAMPLE_ME,
      product: SAMPLE_PRODUCT,
      nudge: SAMPLE_NUDGE,
      focusPlan: null,
      goal: {
        id: 'sample-3',
        goal_type: 'monthly_recurring',
        pace_status: 'achieved',
        progress_pct: 100,
        progress_value: 5,
        target_value: 5,
        unit: 'count',
        current_period_end: futureDate(12),
      },
    },
  },
  {
    shape: 'compliance_deadline',
    input: {
      me: SAMPLE_ME,
      product: { name: 'KYC दस्तावेज़', kind: 'activity' },
      nudge: { cta: 'आज ही दस्तावेज़ जमा करें' },
      focusPlan: null,
      goal: {
        id: 'sample-4',
        goal_type: 'one_time',
        due_date: futureDate(5),
        pace_status: 'at_risk',
        progress_pct: 60,
        progress_value: 3,
        target_value: 5,
        unit: 'count',
        current_period_end: futureDate(5),
      },
    },
  },
  {
    shape: 'onetime_progress',
    input: {
      me: SAMPLE_ME,
      product: { name: 'ट्रेडिंग बैलेंस', kind: 'product' },
      nudge: { cta: 'आज ही ₹500 और जमा करें' },
      focusPlan: null,
      goal: {
        id: 'sample-5',
        goal_type: 'one_time',
        due_date: null,
        pace_status: 'at_risk',
        progress_pct: 60,
        progress_value: 1500,
        target_value: 2000,
        unit: 'inr',
        current_period_end: futureDate(12),
      },
    },
  },
];

function buildPreviews() {
  return SAMPLES.map(({ shape, input }) => {
    const content = buildEmailContent(input);
    return { shape, subject: content.subject, html: content.html };
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function createHandler() {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}` } });
      return true;
    }
    const auth = req.auth;
    if (!isAdminOwn(auth) && !isOperator(auth)) {
      sendJson(res, 403, { error: { code: 'forbidden', message: 'Not authorized to view message template previews.' } });
      return true;
    }

    sendJson(res, 200, { data: buildPreviews() });
    return true;
  };
}

module.exports = { createHandler, BASE_PATH };
