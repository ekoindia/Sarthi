'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDailyPlanMarkdown, validateDailyPlanMarkdown, SCHEMA_VERSION } = require('../dailyPlanExport');

function sampleInput(overrides = {}) {
  return {
    exportId: 'exp-1',
    planDate: '2026-08-14',
    generatedAt: '2026-08-14T04:30:00Z',
    scope: 'business',
    businessRef: 'AEPS',
    entrepreneurs: [
      {
        fullName: 'Rekha Sharma',
        externalRef: 'ME-AEPS-10293',
        business: 'AEPS',
        preferredLanguage: 'hi-IN',
        goalsReferenced: [{ ref: 'G-AEPS-88', type: 'monthly_recurring' }],
        nudges: [
          {
            id: 'N-2026-08-14-0417',
            goalRef: 'G-AEPS-88',
            planStatus: 'verified',
            channel: 'whatsapp',
            priority: 'high',
            language: 'hi-IN',
            what: "You're ₹2,000 short of this month's ₹50,000 AePS target with 4 days left.",
            why: 'Aug GTV is ₹48,000 (96% of target); pace slipped below track after a flat week.',
            cta: 'Do 3 more AePS cash-outs today to close the gap.',
          },
        ],
      },
    ],
    ...overrides,
  };
}

test('builds a schema-declared, checksummed document that round-trips through validation', () => {
  const { markdown, checksum, totals } = buildDailyPlanMarkdown(sampleInput());
  assert.equal(totals.entrepreneurs, 1);
  assert.equal(totals.nudges, 1);
  assert.equal(totals.by_channel.whatsapp, 1);
  assert.match(markdown, new RegExp(`schema: ${SCHEMA_VERSION}`));
  assert.match(markdown, /checksum: sha256:/);
  assert.match(markdown, /^# Daily Nudge Plan — 2026-08-14/m);
  assert.match(markdown, /### Rekha Sharma \(ME-AEPS-10293\)/);
  assert.match(markdown, /#### Nudge N-2026-08-14-0417/);

  const validation = validateDailyPlanMarkdown(markdown);
  assert.equal(validation.ok, true, validation.errors.join('; '));
  assert.equal(validation.frontMatter.checksum, checksum);
  assert.equal(validation.frontMatter.plan_date, '2026-08-14');
  assert.equal(validation.frontMatter.totals.nudges, 1);
});

test('a day with zero eligible nudges still produces a valid, finalized-shape document', () => {
  const { markdown, totals } = buildDailyPlanMarkdown(sampleInput({ entrepreneurs: [] }));
  assert.equal(totals.nudges, 0);
  assert.equal(totals.entrepreneurs, 0);
  const validation = validateDailyPlanMarkdown(markdown);
  assert.equal(validation.ok, true, validation.errors.join('; '));
});

test('rejects an unsupported schema version', () => {
  const { markdown } = buildDailyPlanMarkdown(sampleInput());
  const tampered = markdown.replace(`schema: ${SCHEMA_VERSION}`, 'schema: daily-plan.v2');
  const validation = validateDailyPlanMarkdown(tampered);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((e) => /unsupported schema/.test(e)));
});

test('detects a corrupted body via checksum mismatch', () => {
  const { markdown } = buildDailyPlanMarkdown(sampleInput());
  const tampered = markdown.replace('Rekha Sharma', 'Someone Else');
  const validation = validateDailyPlanMarkdown(tampered);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((e) => /checksum mismatch/.test(e)));
});

test('renders an optional Withheld section for transparency without affecting execution content', () => {
  const { markdown } = buildDailyPlanMarkdown(
    sampleInput({
      withheld: [{ meName: 'Amit Kumar', meRef: 'ME-AEPS-1', goalRef: 'G-AEPS-2', channel: 'call', reason: 'fatigue_cap' }],
    })
  );
  assert.match(markdown, /## Withheld/);
  assert.match(markdown, /Amit Kumar \(ME-AEPS-1\)/);
});

test('rejects a non-ISO planDate before ever hashing the body', () => {
  assert.throws(() => buildDailyPlanMarkdown(sampleInput({ planDate: '14-08-2026' })), /ISO date/);
});

test('rejects an unknown scope value', () => {
  assert.throws(() => buildDailyPlanMarkdown(sampleInput({ scope: 'global' })), /platform.*business/);
});
