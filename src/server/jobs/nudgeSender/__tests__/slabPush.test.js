'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { buildEmailContentForNudge, buildSlabPushContent } = require('../emailTemplate');
const { buildWhatsAppExportWorkbook } = require('../../../agent/whatsappExport');

function withFlag(value, fn) {
  const before = process.env.SLAB_PUSH_MESSAGES;
  if (value === undefined) delete process.env.SLAB_PUSH_MESSAGES;
  else process.env.SLAB_PUSH_MESSAGES = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.SLAB_PUSH_MESSAGES;
    else process.env.SLAB_PUSH_MESSAGES = before;
  }
}

function fixture(counts, { target = 'Slab-2', gain = 360, periodEnd = '2099-01-01' } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP1', full_name: 'Ramesh Kumar' });
  const goals = {};
  for (const [ref, progress] of Object.entries(counts)) {
    const pa = seedProductActivity(db, businessId, { external_ref: ref, name: ref.toUpperCase() });
    const id = seedGoal(db, businessId, meId, pa, { external_ref: `g-${ref}` });
    db.prepare('UPDATE goal SET progress_value = ?, target_value = 30, current_period_end = ? WHERE id = ?').run(progress, periodEnd, id);
    goals[ref] = db.prepare('SELECT * FROM goal WHERE id = ?').get(id);
  }
  db.prepare("INSERT INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, '2026-10-08', 'dfs_slab', 'CSP1', ?, ?)").run(
    businessId, gain, JSON.stringify({ target_slab: target, target_inr: 1500, target_abm_pct: 90, last_inr: 1200, last_slab: 'Slab-1', incentive_gain: 300, abm_gain: 60 })
  );
  const me = { id: meId, full_name: 'Ramesh Kumar', external_ref: 'CSP1' };
  const goal = goals.pmjdy;
  return { db, businessId, input: { me, goal, product: { name: 'PMJDY', external_ref: 'pmjdy', kind: 'product' }, nudge: { cta: 'x' }, focusPlan: { focus_goal_id: goal.id, focus_reason: 'furthest_behind' } } };
}

// Slab-2 needs PMJDY 10, PMJJBY 14, PMSBY 25, APY 4 (any three of the four)
const CLOSE = { pmjdy: 8, pmjjby: 11, pmsby: 4, apy: 4 }; // APY done, PMJDY 2 and PMJJBY 3 more

test('OFF by default: without SLAB_PUSH_MESSAGES=on the ordinary message is still the one that goes', () => {
  const { db, businessId, input } = fixture(CLOSE);
  withFlag(undefined, () => {
    assert.equal(buildSlabPushContent(db, businessId, input), null);
    assert.notEqual(buildEmailContentForNudge(db, businessId, input).shape, 'slab_push');
  });
});

test('ON: a CSP two PMJDY and three PMJJBY from Slab-2 is told exactly that, with what it pays', () => {
  const { db, businessId, input } = fixture(CLOSE);
  withFlag('on', () => {
    const c = buildEmailContentForNudge(db, businessId, input);
    assert.equal(c.shape, 'slab_push');
    assert.match(c.text, /^नमस्ते Ramesh Kumar जी, इस महीने Slab-2 पाने के लिए बस 2 PMJDY और 3 PMJJBY बाकी हैं।/);
    assert.match(c.text, /इससे ₹1,500 एक्स्ट्रा इंसेंटिव और बैलेंस कमीशन 90% मिलेगा।/);
    assert.match(c.text, /\d+ दिन बचे हैं, आज ही करें।$/);
    assert.equal(c.slabPushMeta.slab, 'Slab-2');
    assert.equal(c.slabPushMeta.slabNeeds, '2 PMJDY और 3 PMJJBY');
    assert.equal(c.slabPushMeta.slabIncentive, '1,500');
    assert.equal(c.slabPushMeta.slabAbmPct, 90);
    assert.equal(c.slabPushMeta.extraTotal, 5);
  });
});

test('ON, but never when it would be wrong: too far away, already reached, no days left, not the carrier goal', () => {
  withFlag('on', () => {
    const far = fixture({ pmjdy: 0, pmjjby: 0, pmsby: 0, apy: 0 }); // needs 4+10+14 = 28 more (> 12)
    assert.equal(buildSlabPushContent(far.db, far.businessId, far.input), null, 'too far to be a realistic ask');

    const done = fixture({ pmjdy: 10, pmjjby: 14, pmsby: 0, apy: 4 }); // 3 of 4 already
    assert.equal(buildSlabPushContent(done.db, done.businessId, done.input), null, 'already at the slab');

    const over = fixture(CLOSE, { periodEnd: '2000-01-01' });
    assert.equal(buildSlabPushContent(over.db, over.businessId, over.input), null, 'no days left');

    const other = fixture(CLOSE);
    assert.equal(buildSlabPushContent(other.db, other.businessId, { ...other.input, focusPlan: { focus_goal_id: 'some-other-goal' } }), null, 'only one message per CSP: the carrier goal');

    const small = fixture(CLOSE, { gain: 100 });
    assert.equal(buildSlabPushContent(small.db, small.businessId, small.input), null, 'not worth a message');
  });
});

test('the export workbook carries the slab fields so the external sender can fill its template', async () => {
  const buf = await buildWhatsAppExportWorkbook([
    { name: 'Ramesh Kumar', phone: '919000000000', message: 'm', shape: 'slab_push', meta: { slab: 'Slab-2', slabIncentive: '1,500', slabAbmPct: 90, slabNeeds: '2 PMJDY और 3 PMJJBY', daysLeft: 11 } },
  ]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const sheet = wb.worksheets[0];
  const header = sheet.getRow(1).values.slice(1);
  for (const h of ['Shape', 'Slab', 'Slab Incentive', 'Slab Avg Balance Pct', 'Slab Needs', 'Days Left']) assert.ok(header.includes(h), h);
  const row = sheet.getRow(2).values.slice(1);
  assert.equal(row[header.indexOf('Shape')], 'slab_push');
  assert.equal(row[header.indexOf('Slab Needs')], '2 PMJDY और 3 PMJJBY');
  assert.equal(String(row[header.indexOf('Slab Avg Balance Pct')]), '90');
});
