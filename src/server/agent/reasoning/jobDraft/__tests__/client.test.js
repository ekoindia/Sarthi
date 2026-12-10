'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { callOffline, draftJob } = require('../client');
const validation = require('../../../../entities/jobs/validation');

test('callOffline is deterministic and always produces a draft validateCreate accepts', () => {
  const draft = callOffline({}, 'If a goal is inactive for more than 10 days, email the RM.');
  const result = validation.validateCreate(draft);
  assert.equal(result.fieldErrors, undefined);
  assert.equal(draft.conditions[0].field, 'days_inactive');
  assert.equal(draft.conditions[0].op, 'gt');
  assert.equal(draft.conditions[0].value, 10);
  assert.equal(draft.recipients[0].channels[0].type, 'email');
  assert.equal(draft.recipients[0].channels[0].field, 'me_email');
});

test('callOffline picks whatsapp when the description says so, and defaults to 7 days when none is given', () => {
  const draft = callOffline({}, 'Nudge the partner over WhatsApp when inactive.');
  assert.equal(draft.conditions[0].value, 7);
  assert.equal(draft.recipients[0].channels[0].type, 'whatsapp');
  assert.equal(draft.recipients[0].channels[0].field, 'me_phone');
  assert.match(draft.recipients[0].channels[0].template, /^\d+~/); // <template id>~... shape
});

test('callOffline picks "lt" for "less than"/"under"/"fewer than" phrasing', () => {
  assert.equal(callOffline({}, 'if progress is under 3 days').conditions[0].op, 'lt');
  assert.equal(callOffline({}, 'fewer than 3 days').conditions[0].op, 'lt');
  assert.equal(callOffline({}, 'more than 3 days').conditions[0].op, 'gt');
});

test('draftJob({offline}) routes to callOffline and never throws provider_not_configured', async () => {
  const settings = { get: (key) => (key === 'llm.provider' ? 'offline' : undefined) };
  const draft = await draftJob({ config: {}, settings, secrets: null }, 'inactive 5 days, email');
  assert.equal(draft.conditions[0].value, 5);
});

test('draftJob throws ProviderNotConfiguredError when nothing is selected', async () => {
  const settings = { get: () => undefined };
  await assert.rejects(
    () => draftJob({ config: {}, settings, secrets: null }, 'anything'),
    (err) => err.code === 'provider_not_configured'
  );
});
