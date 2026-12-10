'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness } = require('../../../entities/jobs/__tests__/helpers');
const { buildWhatsAppContent } = require('../whatsappTemplate');

function seedTemplate(db, businessId, name, templateId, variables) {
  db.prepare(
    `INSERT INTO whatsapp_template (id, business_id, name, template_id, variables, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, name, templateId, JSON.stringify(variables), Date.now(), Date.now());
}

const PRODUCT = { name: 'PMJDY', kind: 'product' };

test('monthly_progress: fills all 6 slots from real progress/deadline data, dates and name in English', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'monthly_progress', '1789526', ['Name', 'Product', 'Progress (X/Y)', 'Percent', 'Days left', 'Deadline']);

  const goal = {
    id: 'g1',
    goal_type: 'monthly_recurring',
    pace_status: 'at_risk',
    target_value: 10,
    progress_value: 4,
    progress_pct: 40,
    unit: 'count',
    current_period_end: '2026-08-31',
  };
  const { templateInfo, shape, templateName } = buildWhatsAppContent(db, businessId, {
    me: { full_name: 'Rekha' },
    goal,
    product: PRODUCT,
    focusPlan: null,
  });

  assert.equal(shape, 'monthly_progress');
  assert.equal(templateName, 'monthly_progress');
  const parts = templateInfo.split('~');
  assert.equal(parts.length, 7);
  assert.equal(parts[0], '1789526');
  assert.equal(parts[1], 'Rekha');
  assert.equal(parts[2], 'PMJDY');
  assert.equal(parts[3], '4/10');
  assert.equal(parts[6], '31 August 2026'); // English month name, never Hindi (अगस्त)
  assert.equal(parts[4], '40%');
});

test('slab_incentive: pulls the ₹ amount and tier straight from the focus plan rationale', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'slab_incentive', '1789528', ['Name', 'Gap + unit', 'Bonus amount', 'Slab name', 'Deadline']);

  const goal = {
    id: 'g1',
    goal_type: 'monthly_recurring',
    pace_status: 'at_risk',
    target_value: 10,
    progress_value: 8,
    progress_pct: 80,
    unit: 'count',
    current_period_end: '2026-08-31',
  };
  const focusPlan = {
    focus_goal_id: 'g1',
    focus_reason: 'slab_unlock',
    rationale: 'PMJDY is 2 short of the Slab-2 threshold — closing that gap unlocks a ₹500/month DFS incentive (3 of 4 products already qualify).',
  };
  const { templateInfo, shape } = buildWhatsAppContent(db, businessId, { me: { full_name: 'Rekha' }, goal, product: PRODUCT, focusPlan });

  assert.equal(shape, 'slab_incentive');
  const parts = templateInfo.split('~');
  assert.equal(parts.length, 6);
  assert.equal(parts[0], '1789528');
  assert.equal(parts[2], '2'); // gap: target 10 - progress 8
  assert.equal(parts[3], '₹500');
  assert.equal(parts[4], 'Slab-2');
});

test('achieved: only Name and Product, regardless of progress numbers', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);

  const goal = { id: 'g1', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 10, progress_value: 10, progress_pct: 100, unit: 'count' };
  const { templateInfo, shape } = buildWhatsAppContent(db, businessId, { me: { full_name: 'Rekha' }, goal, product: PRODUCT, focusPlan: null });

  assert.equal(shape, 'achieved');
  assert.equal(templateInfo, '1789531~Rekha~PMJDY');
});

test('throws with a clear message when this business has not registered the required template', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const goal = { id: 'g1', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 10, progress_value: 10, progress_pct: 100, unit: 'count' };

  assert.throws(
    () => buildWhatsAppContent(db, businessId, { me: { full_name: 'Rekha' }, goal, product: PRODUCT, focusPlan: null }),
    /no WhatsApp template registered for "achieved_template"/
  );
});

test('throws rather than sending a variable count that does not match the registered template', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name']); // wrong: only 1, needs 2
  const goal = { id: 'g1', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 10, progress_value: 10, progress_pct: 100, unit: 'count' };

  assert.throws(
    () => buildWhatsAppContent(db, businessId, { me: { full_name: 'Rekha' }, goal, product: PRODUCT, focusPlan: null }),
    /has 1 variable\(s\) registered, but this message needs 2/
  );
});

test('a literal ~ in a variable value never corrupts the templateInfo slot boundaries', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);
  const goal = { id: 'g1', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 10, progress_value: 10, progress_pct: 100, unit: 'count' };

  const { templateInfo } = buildWhatsAppContent(db, businessId, {
    me: { full_name: 'Re~kha' },
    goal,
    product: PRODUCT,
    focusPlan: null,
  });

  assert.equal(templateInfo.split('~').length, 3); // template id + exactly 2 slots, never split further
});

// SARA integration (2026-08-27): when a Nudge's Goal IS the CSP's real
// current DFS-scheme focus, buildWhatsAppContent must use the real
// 'focus_product_weekly' content instead of the ordinary 5-shape system —
// see whatsappTemplate.js#buildFocusDigestContent's header.

function schemeFocusPlan(overrides = {}) {
  return {
    focus_goal_id: 'g-pmsby',
    considered: JSON.stringify([
      { goal_id: 'g-pmjjby', product: 'pmjjby', progress_value: 2, target_value: 5, gap: 3 },
      { goal_id: 'g-pmsby', product: 'pmsby', progress_value: 0, target_value: 20, gap: 20 },
    ]),
    ...overrides,
  };
}

test('the CSP\'s current DFS-scheme focus Goal uses SARA\'s real template, not the ordinary shape system', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'focus_product_weekly', '1790740', ['CSP Name', 'Scheme Summary']);

  const goal = { id: 'g-pmsby', goal_type: 'monthly_recurring', pace_status: 'at_risk', target_value: 20, progress_value: 0, progress_pct: 0, unit: 'count' };
  const result = buildWhatsAppContent(db, businessId, {
    me: { id: 'me-1', full_name: 'Rekha' },
    goal,
    product: { name: 'PMSBY', kind: 'activity' },
    focusPlan: schemeFocusPlan(),
  });

  assert.equal(result.shape, 'scheme_focus_digest');
  assert.equal(result.templateName, 'focus_product_weekly');
  const [templateId, name, summary] = result.templateInfo.split('~');
  assert.equal(templateId, '1790740');
  assert.equal(name, 'Rekha');
  assert.match(summary, /PMSBY-0/);
  assert.match(summary, /Aaj ka focus: Pradhan Mantri Suraksha Bima Yojana mein abhi 20 enrollment baki hain/);
  assert.ok(result.focusDigestMeta);
  assert.equal(result.focusDigestMeta.meId, 'me-1');
  assert.equal(result.focusDigestMeta.focusProduct, 'pmsby');
});

test('a Nudge for a SIBLING goal (not the current focus) falls through to the ordinary shape system', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'focus_product_weekly', '1790740', ['CSP Name', 'Scheme Summary']);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);

  const goal = { id: 'g-pmjjby', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 5, progress_value: 5, progress_pct: 100, unit: 'count' };
  const result = buildWhatsAppContent(db, businessId, {
    me: { id: 'me-1', full_name: 'Rekha' },
    goal,
    product: { name: 'PMJJBY', kind: 'activity' },
    focusPlan: schemeFocusPlan(), // focus_goal_id is 'g-pmsby', not this goal
  });

  assert.equal(result.shape, 'achieved');
  assert.equal(result.focusDigestMeta, undefined);
});

test('a Nudge whose current focus is NOT a DFS scheme (Eric territory) falls through to the ordinary shape system', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'focus_product_weekly', '1790740', ['CSP Name', 'Scheme Summary']);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);

  const goal = { id: 'g-login', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 21, progress_value: 21, progress_pct: 100, unit: 'count' };
  const result = buildWhatsAppContent(db, businessId, {
    me: { id: 'me-1', full_name: 'Rekha' },
    goal,
    product: { name: 'Login Days', kind: 'activity' },
    focusPlan: schemeFocusPlan({
      focus_goal_id: 'g-login',
      considered: JSON.stringify([{ goal_id: 'g-login', product: 'login-days', progress_value: 21, target_value: 21, gap: 0 }]),
    }),
  });

  assert.equal(result.shape, 'achieved');
});

// Real bug found live 2026-08-27: a CSP already reached today by ANOTHER
// path (the old standalone batch's leftover data, a manual "Run now", or a
// second Nudge that also matched the focus Goal) must NOT trigger a second
// real send attempt — without this check, the send would go out for real
// and THEN the audit-log write would hit csp_focus_digest_action's real
// UNIQUE(micro_entrepreneur_id, day_key) constraint, throwing inside the
// send try/catch and marking an actually-successful real WhatsApp send as
// `send_failed`.
test('a CSP already actioned today (any real prior send) falls through — never attempts a duplicate real send', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const { seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Rekha' });
  seedTemplate(db, businessId, 'focus_product_weekly', '1790740', ['CSP Name', 'Scheme Summary']);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);

  const today = new Date().toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, today, Date.now());

  const goal = { id: 'g-pmsby', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 20, progress_value: 20, progress_pct: 100, unit: 'count' };
  const result = buildWhatsAppContent(
    db,
    businessId,
    { me: { id: meId, full_name: 'Rekha' }, goal, product: { name: 'PMSBY', kind: 'activity' }, focusPlan: schemeFocusPlan() },
    new Date()
  );

  assert.notEqual(result.shape, 'scheme_focus_digest', 'must fall through — this CSP was already reached today');
  assert.equal(result.shape, 'achieved');
});

test('falls through to the ordinary shape system when no focus_product_weekly template is registered, rather than throwing', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedTemplate(db, businessId, 'achieved_template', '1789531', ['Name', 'Product']);

  const goal = { id: 'g-pmsby', goal_type: 'monthly_recurring', pace_status: 'achieved', target_value: 20, progress_value: 20, progress_pct: 100, unit: 'count' };
  const result = buildWhatsAppContent(db, businessId, {
    me: { id: 'me-1', full_name: 'Rekha' },
    goal,
    product: { name: 'PMSBY', kind: 'activity' },
    focusPlan: schemeFocusPlan({ considered: JSON.stringify([{ goal_id: 'g-pmsby', product: 'pmsby', progress_value: 20, target_value: 20, gap: 0 }]) }),
  });

  assert.equal(result.shape, 'achieved');
});
