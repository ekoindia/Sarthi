'use strict';

// GET /achievements/summary — real product-wise and CSP-wise rollups.
// Exercises repository.summary() and controller.summary() directly against
// real seeded Goals (the same real target_value/progress_value every other
// progress surface in this app already trusts).

const test = require('node:test');
const assert = require('node:assert/strict');
const repository = require('../repository');
const controller = require('../controller');
const { freshDb, insertBusiness, insertMicroEntrepreneur, insertProductActivity, insertGoal, OPERATOR, admin } = require('./testFixtures');

function setProgress(db, goalId, progressValue, targetValue) {
  const pct = targetValue > 0 ? Math.round((progressValue / targetValue) * 1000) / 10 : 0;
  db.prepare('UPDATE goal SET progress_value = ?, progress_pct = ? WHERE id = ?').run(progressValue, pct, goalId);
}

test('repository.summary: rolls up real target/progress by product across every CSP', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pmsbyPa = insertProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY' });
  const apyPa = insertProductActivity(db, businessId, { external_ref: 'apy', name: 'APY' });

  const me1 = insertMicroEntrepreneur(db, businessId, { full_name: 'Rekha' });
  const me2 = insertMicroEntrepreneur(db, businessId, { full_name: 'Suresh' });

  const g1 = insertGoal(db, businessId, me1, pmsbyPa, { target_value: 20 });
  setProgress(db, g1, 15, 20);
  const g2 = insertGoal(db, businessId, me2, pmsbyPa, { target_value: 10, external_ref: 'g2' });
  setProgress(db, g2, 10, 10); // achieved
  const g3 = insertGoal(db, businessId, me1, apyPa, { target_value: 5, external_ref: 'g3' });
  setProgress(db, g3, 2, 5);

  const result = repository.summary(db, { businessId });

  assert.equal(result.totals.goal_count, 3);
  assert.equal(result.totals.csp_count, 2);
  assert.equal(result.totals.achieved_count, 1);

  const pmsby = result.by_product.find((p) => p.product_ref === 'pmsby');
  assert.ok(pmsby);
  assert.equal(pmsby.csp_count, 2);
  assert.equal(pmsby.goal_count, 2);
  assert.equal(pmsby.total_progress, 25);
  assert.equal(pmsby.total_target, 30);
  assert.equal(pmsby.pct, 83.3);
  assert.equal(pmsby.achieved_count, 1);

  const apy = result.by_product.find((p) => p.product_ref === 'apy');
  assert.equal(apy.total_progress, 2);
  assert.equal(apy.total_target, 5);
  assert.equal(apy.pct, 40);
});

test('repository.summary: excludes total-transactions (Eric\'s internal commission-eligibility activity) from by_product', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pmsbyPa = insertProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY' });
  const txnPa = insertProductActivity(db, businessId, {
    external_ref: 'total-transactions',
    name: 'Total Transactions',
    kind: 'activity',
  });
  const me = insertMicroEntrepreneur(db, businessId);
  insertGoal(db, businessId, me, pmsbyPa, { target_value: 10 });
  insertGoal(db, businessId, me, txnPa, { target_value: 100, external_ref: 'g-txn' });

  const result = repository.summary(db, { businessId });

  assert.equal(result.by_product.length, 1);
  assert.equal(result.by_product[0].product_ref, 'pmsby');
  assert.equal(
    result.by_product.some((p) => p.product_ref === 'total-transactions'),
    false
  );
});

test('repository.summary: rolls up by CSP, ranked by real average progress', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pa = insertProductActivity(db, businessId);
  const meTop = insertMicroEntrepreneur(db, businessId, { full_name: 'Top Performer', external_ref: 'CSP-TOP' });
  const meLow = insertMicroEntrepreneur(db, businessId, { full_name: 'Behind Pace', external_ref: 'CSP-LOW' });

  const gTop = insertGoal(db, businessId, meTop, pa, { target_value: 10 });
  setProgress(db, gTop, 10, 10);
  const gLow = insertGoal(db, businessId, meLow, pa, { target_value: 10, external_ref: 'g-low' });
  setProgress(db, gLow, 1, 10);

  const result = repository.summary(db, { businessId });

  assert.equal(result.by_csp.length, 2);
  assert.equal(result.by_csp[0].csp_code, 'CSP-TOP', 'highest real progress ranks first');
  assert.equal(result.by_csp[0].avg_progress_pct, 100);
  assert.equal(result.by_csp[0].achieved_count, 1);
  assert.equal(result.by_csp[1].csp_code, 'CSP-LOW');
  assert.equal(result.by_csp[1].avg_progress_pct, 10);
  assert.equal(result.by_csp[1].achieved_count, 0);
});

test('repository.summary: only counts real ACTIVE goals, not paused/cancelled/achieved-terminal ones', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pa = insertProductActivity(db, businessId);
  const me = insertMicroEntrepreneur(db, businessId);
  insertGoal(db, businessId, me, pa, { target_value: 10, status: 'paused' });
  insertGoal(db, businessId, me, pa, { target_value: 10, status: 'cancelled', external_ref: 'g2' });

  const result = repository.summary(db, { businessId });
  assert.equal(result.totals.goal_count, 0);
  assert.equal(result.by_product.length, 0);
  assert.equal(result.by_csp.length, 0);
});

test('repository.summary: scopes strictly to the given business, never leaks another business\'s real numbers', () => {
  const db = freshDb();
  const businessA = insertBusiness(db);
  const businessB = insertBusiness(db);
  const paA = insertProductActivity(db, businessA);
  const paB = insertProductActivity(db, businessB);
  const meA = insertMicroEntrepreneur(db, businessA);
  const meB = insertMicroEntrepreneur(db, businessB);
  insertGoal(db, businessA, meA, paA, { target_value: 10 });
  insertGoal(db, businessB, meB, paB, { target_value: 999, external_ref: 'g-b' });

  const result = repository.summary(db, { businessId: businessA });
  assert.equal(result.totals.goal_count, 1);
  assert.equal(result.by_product[0].total_target, 10);
});

test('controller.summary: business_admin is pinned to their own business, cannot pass a different one', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pa = insertProductActivity(db, businessId);
  const me = insertMicroEntrepreneur(db, businessId);
  insertGoal(db, businessId, me, pa, { target_value: 10 });

  const ok = controller.summary({ db, auth: admin(businessId) }, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.body.totals.goal_count, 1);

  const otherBusiness = insertBusiness(db);
  const forbidden = controller.summary({ db, auth: admin(businessId) }, { business_id: otherBusiness });
  assert.equal(forbidden.status, 403);
});

test('controller.summary: operator without a business_id or business_ids gets a real validation error, not a silent empty result', () => {
  const db = freshDb();
  const result = controller.summary({ db, auth: OPERATOR }, {});
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, 'validation_error');
});

test('controller.summary: unauthenticated request is rejected', () => {
  const db = freshDb();
  const result = controller.summary({ db, auth: null }, {});
  assert.equal(result.status, 401);
});

test('repository.productCsps: lists real per-CSP progress for one product only, ranked by pct', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pmsbyPa = insertProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY' });
  const apyPa = insertProductActivity(db, businessId, { external_ref: 'apy', name: 'APY' });

  const meTop = insertMicroEntrepreneur(db, businessId, { full_name: 'Top Performer', external_ref: 'CSP-TOP' });
  const meLow = insertMicroEntrepreneur(db, businessId, { full_name: 'Behind Pace', external_ref: 'CSP-LOW' });

  const gTop = insertGoal(db, businessId, meTop, pmsbyPa, { target_value: 10 });
  setProgress(db, gTop, 10, 10);
  const gLow = insertGoal(db, businessId, meLow, pmsbyPa, { target_value: 10, external_ref: 'g-low' });
  setProgress(db, gLow, 2, 10);
  // A different product for meTop must not leak into the pmsby-only drill-down.
  const gOther = insertGoal(db, businessId, meTop, apyPa, { target_value: 5, external_ref: 'g-other' });
  setProgress(db, gOther, 5, 5);

  const rows = repository.productCsps(db, { businessId, productActivityId: pmsbyPa });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].csp_code, 'CSP-TOP');
  assert.equal(rows[0].pct, 100);
  assert.equal(rows[0].achieved_count, 1);
  assert.equal(rows[1].csp_code, 'CSP-LOW');
  assert.equal(rows[1].pct, 20);
});

test('controller.productCsps: business_admin pinned, operator needs business_id, unauthenticated rejected', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const pa = insertProductActivity(db, businessId);
  const me = insertMicroEntrepreneur(db, businessId);
  insertGoal(db, businessId, me, pa, { target_value: 10 });

  const ok = controller.productCsps({ db, auth: admin(businessId) }, pa, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.length, 1);

  const otherBusiness = insertBusiness(db);
  const forbidden = controller.productCsps({ db, auth: admin(businessId) }, pa, { business_id: otherBusiness });
  assert.equal(forbidden.status, 403);

  const noBiz = controller.productCsps({ db, auth: OPERATOR }, pa, {});
  assert.equal(noBiz.status, 400);

  const noAuth = controller.productCsps({ db, auth: null }, pa, {});
  assert.equal(noAuth.status, 401);
});
