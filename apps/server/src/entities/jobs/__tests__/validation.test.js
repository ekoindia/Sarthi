'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const validation = require('../validation');

function baseBody(overrides = {}) {
  return {
    name: 'Test job',
    data_source: { type: 'internal', entity: 'goal' },
    conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
    recipients: [{ label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'hi' }] }],
    cadence: 'manual',
    ...overrides,
  };
}

test('validateCreate defaults guardrails to null when omitted', () => {
  const { value, fieldErrors } = validation.validateCreate(baseBody());
  assert.equal(fieldErrors, undefined);
  assert.equal(value.guardrails, null);
});

test('validateCreate accepts a well-formed guardrails object', () => {
  const { value, fieldErrors } = validation.validateCreate(
    baseBody({ guardrails: { identityField: 'cspCode', cooldownDays: 1, maxNudges: 4 } })
  );
  assert.equal(fieldErrors, undefined);
  assert.deepEqual(value.guardrails, { identityField: 'cspCode', cooldownDays: 1, maxNudges: 4 });
});

test('validateCreate requires identityField when guardrails is set', () => {
  const { fieldErrors } = validation.validateCreate(baseBody({ guardrails: { cooldownDays: 1 } }));
  assert.ok(fieldErrors.some((fe) => fe.field === 'guardrails.identityField'));
});

test('validateCreate rejects a negative cooldownDays or non-positive maxNudges', () => {
  const negCooldown = validation.validateCreate(baseBody({ guardrails: { identityField: 'x', cooldownDays: -1 } }));
  assert.ok(negCooldown.fieldErrors.some((fe) => fe.field === 'guardrails.cooldownDays'));

  const badCap = validation.validateCreate(baseBody({ guardrails: { identityField: 'x', maxNudges: 0 } }));
  assert.ok(badCap.fieldErrors.some((fe) => fe.field === 'guardrails.maxNudges'));
});

test('validateCreate accepts google_sheet fieldTransforms and rejects an unknown parser', () => {
  const googleSheetBody = (fieldTransforms) =>
    baseBody({
      data_source: { type: 'google_sheet', spreadsheetId: 'sheet-1', range: 'A1:Z', secretKey: 'k', fieldTransforms },
    });

  const good = validation.validateCreate(
    googleSheetBody([{ sourceField: 'Inactivity Days', as: 'inactivityDays', parser: 'inactivity_days_text' }])
  );
  assert.equal(good.fieldErrors, undefined);
  assert.deepEqual(good.value.data_source.fieldTransforms, [
    { sourceField: 'Inactivity Days', as: 'inactivityDays', parser: 'inactivity_days_text' },
  ]);

  const bad = validation.validateCreate(googleSheetBody([{ sourceField: 'x', as: 'y', parser: 'not_real' }]));
  assert.ok(bad.fieldErrors.some((fe) => fe.field === 'data_source.fieldTransforms[0].parser'));
});

test('validatePatch only touches guardrails when the key is present in the body', () => {
  const untouched = validation.validatePatch({ name: 'renamed' });
  assert.equal('guardrails' in untouched.value, false);

  const cleared = validation.validatePatch({ guardrails: null });
  assert.equal(cleared.value.guardrails, null);
});
