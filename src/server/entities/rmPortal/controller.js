'use strict';

// Transport-agnostic handlers for the RM (Relationship Manager) portal. Two audiences,
// same `ctx = { db, auth }` / `{ status, body }` shape as every other entity controller:
//
//   - business_admin: POST /api/v1/rm-accounts/provision — auto-creates one login per
//     distinct rm_name found on this business's active CSPs (per explicit request: "make
//     user id and password"), skipping any rm_name that already has an account. The
//     plaintext password is returned ONLY in this response — never stored, never logged,
//     never re-shown after this call.
//   - rm: GET /api/v1/rm/call-list, GET /api/v1/rm/revenue — scoped to the CSPs whose
//     `rm_name` matches this RM's own account, never client-suppliable.

const crypto = require('node:crypto');
const usersRepository = require('../users/repository');
const password = require('../users/password');
const rmRepository = require('./repository');
const rmPlan = require('../../jobs/rmPlan/runner');
const rmHistory = require('./history');
const rmAsk = require('./ask');
const catchment = require('../../catchment');
const { openSource } = require('../../jobs/opsWatchdog/runner');
const { mappedSource } = require('../../sourceSync/mapped');

// The whole business's monthly revenue target this feature is built around: ₹1 crore,
// month on month, in commission terms. The actual figures come from growth_score
// (jobs/growthScoring), built from the rack server's real commission data.
const BUSINESS_MONTHLY_TARGET_INR = 1_00_00_000; // the default; a business can set its own (businessSettings)
const businessSettings = require('../../businessSettings/store');

function errorResponse(status, code, message, fieldErrors) {
  return {
    status,
    body: {
      error: {
        code,
        message,
        ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}),
      },
    },
  };
}

function requireAuth(ctx) {
  if (!ctx.auth || !ctx.auth.role || !ctx.auth.userId) {
    return errorResponse(401, 'unauthorized', 'No or invalid session.');
  }
  return null;
}

function requireBusinessAdmin(ctx) {
  if (ctx.auth.role !== 'business_admin' && ctx.auth.role !== 'operator') {
    return errorResponse(403, 'forbidden', 'Only a Business Admin or an Operator may provision RM accounts.');
  }
  return null;
}

function requireRm(ctx) {
  if (ctx.auth.role !== 'rm') {
    return errorResponse(403, 'forbidden', 'Only an RM account may use this route.');
  }
  return null;
}

// The IST calendar date: the working day an RM in India is actually living.
function todayIso(now = new Date()) {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function slugify(name) {
  return String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 40) || 'rm';
}

// Random, human-typeable password — 12 chars, unambiguous alphabet (no 0/O/1/l/I),
// same "shown once, generated server-side" contract as the admin screen that displays it.
function generatePassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function uniqueEmailFor(db, rmName, businessId) {
  const base = `rm.${slugify(rmName)}.${businessId.slice(0, 8)}@rm.tara.internal`;
  if (!usersRepository.findByEmail(db, base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `rm.${slugify(rmName)}.${businessId.slice(0, 8)}.${i}@rm.tara.internal`;
    if (!usersRepository.findByEmail(db, candidate)) return candidate;
  }
  throw new Error(`could not find a free email for rm_name '${rmName}'`);
}

// The business an admin-type caller is acting on: a Business Admin's own; an Operator
// (no business of their own) must name an existing one.
function resolveAdminBusiness(ctx, requestedId) {
  const businessId = ctx.auth.role === 'operator' ? requestedId : ctx.auth.businessId;
  if (!businessId) return { err: errorResponse(403, 'business_scope_required', 'No business scope on this session.') };
  if (ctx.auth.role === 'operator' && !ctx.db.prepare('SELECT 1 FROM business WHERE id = ?').get(businessId)) {
    return { err: errorResponse(404, 'not_found', 'No such business.') };
  }
  return { businessId };
}

// GET /api/v1/rm-accounts — the RM logins that exist (names and status only — never a password).
function listAccounts(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;
  const { businessId, err } = resolveAdminBusiness(ctx, query.businessId);
  if (err) return err;
  const rows = ctx.db.prepare("SELECT rm_name, status FROM user WHERE business_id = ? AND role = 'rm' ORDER BY rm_name").all(businessId);
  return { status: 200, body: { accounts: rows.map((r) => ({ rm_name: r.rm_name, username: r.rm_name, status: r.status })) } };
}

// POST /api/v1/rm-accounts/reset { rm_name, password, businessId? } — the admin sets a new
// password for one RM login (the old one cannot be read back, only replaced).
function resetPassword(ctx, body = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;
  const { businessId, err } = resolveAdminBusiness(ctx, body.businessId);
  if (err) return err;
  if (typeof body.password !== 'string' || body.password.length < 5) return errorResponse(422, 'validation_error', 'Password must be at least 5 characters.');
  const row = ctx.db.prepare("SELECT id FROM user WHERE business_id = ? AND role = 'rm' AND rm_name = ?").get(businessId, String(body.rm_name || ''));
  if (!row) return errorResponse(404, 'not_found', 'No such RM login.');
  ctx.db.prepare('UPDATE user SET password_hash = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(password.hash(body.password), Date.now(), ctx.auth.userId, row.id);
  return { status: 200, body: { ok: true, rm_name: body.rm_name } };
}

// POST /api/v1/rm-accounts/provision — business_admin only. Idempotent: an rm_name that
// already has an account is skipped (repository.listRmNamesByBusiness), so calling this
// again after the Calling Sheet adds a new RM only creates accounts for the new name(s).
function provisionAccounts(ctx, body = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;

  // A Business Admin provisions for their own business; an Operator (no business of their
  // own) must name the business, which has to exist.
  const businessId = ctx.auth.role === 'operator' ? body.businessId : ctx.auth.businessId;
  if (!businessId) return errorResponse(403, 'business_scope_required', 'No business scope on this session.');
  if (ctx.auth.role === 'operator' && !ctx.db.prepare('SELECT 1 FROM business WHERE id = ?').get(businessId)) {
    return errorResponse(404, 'not_found', 'No such business.');
  }

  // The admin may type one initial password for every new RM login; otherwise each gets a
  // random one. (The system never picks a weak password on its own.)
  const typed = typeof body.password === 'string' && body.password !== '' ? body.password : null;
  if (typed !== null && typed.length < 5) return errorResponse(422, 'validation_error', 'Password must be at least 5 characters.');

  const allRmNames = rmRepository.distinctRmNames(ctx.db, businessId);
  const already = usersRepository.listRmNamesByBusiness(ctx.db, businessId);
  const toCreate = allRmNames.filter((name) => !already.has(name));

  const created = toCreate.map((rmName) => {
    const email = uniqueEmailFor(ctx.db, rmName, businessId);
    const plainPassword = typed !== null ? typed : generatePassword();
    usersRepository.create(ctx.db, {
      id: crypto.randomUUID(),
      businessId,
      role: 'rm',
      email,
      passwordHash: password.hash(plainPassword),
      actorId: ctx.auth.userId,
      actorRole: ctx.auth.role,
      rmName,
    });
    // The only place this plaintext password is ever returned. Not persisted,
    // not logged — the admin must record it now or reset it later.
    return { rm_name: rmName, username: rmName, email, password: typed !== null ? null : plainPassword, password_set_by_admin: typed !== null };
  });

  const skipped = allRmNames.filter((name) => already.has(name));
  return { status: 201, body: { created, skipped_already_provisioned: skipped } };
}

// The logged-in RM's own rm_name — never trusted from the client, always re-read from
// their own stored user row (the session/actor carries only role/businessId/userId).
function currentRmName(ctx) {
  const row = usersRepository.findById(ctx.db, ctx.auth.userId);
  return row ? row.rm_name : null;
}

// GET /api/v1/rm/call-list — today's real, planned nudges for this RM's assigned CSPs,
// each already carrying its own real "why" (the same rationale text every other channel
// of that same Nudge shows) — that IS the call topic, not a re-derived guess.
function callList(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireRm(ctx);
  if (capErr) return capErr;

  const businessId = ctx.auth.businessId;
  const rmName = currentRmName(ctx);
  if (!rmName) return errorResponse(409, 'rm_name_missing', 'This RM account has no rm_name set.');

  const dateStr = typeof query.date === 'string' && query.date ? query.date : todayIso();
  const rows = rmRepository.callListForRm(ctx.db, { businessId, rmName, dateStr });

  const growth = rmRepository.growthForRm(ctx.db, { businessId, rmName, metric: 'commission' });
  const growthByRef = new Map(((growth && growth.csps) || []).map((g) => [g.external_ref, g]));
  const tripped = new Set(rmRepository.tripwireCsps(ctx.db, { businessId, rmName, metric: 'commission' }));

  const calls = rows.map((r) => ({
    nudge_id: r.nudge_id,
    micro_entrepreneur_id: r.me_id,
    external_ref: r.external_ref,
    name: r.full_name,
    phone: r.phone_e164,
    tier: r.tier,
    product: r.product_name,
    topic: r.why,
    message: r.what,
    priority: r.priority,
    channel: r.channel,
    nudge_status: r.status,
    progress_value: r.progress_value,
    target_value: r.target_value,
    // Real earnings context for the call: how this CSP's commission compares with its own usual.
    commission_status: growthByRef.has(r.external_ref) ? growthByRef.get(r.external_ref).status : null,
    commission_growth_pct: growthByRef.has(r.external_ref) ? growthByRef.get(r.external_ref).growth_pct : null,
    declining_two_months: tripped.has(r.external_ref),
  }));

  return { status: 200, body: { date: dateStr, rm_name: rmName, call_count: calls.length, calls } };
}

// GET /api/v1/rm/revenue — this RM's REAL commission and activity, from growth_score.
// The personal target is still this RM's share of the business's ₹1cr/month by book size
// (their active CSP count ÷ the business's), so a bigger book carries a bigger number
// without a manually-assigned per-RM target. Commission is posted by SBI in arrears, so
// `commission.month` is the newest POSTED month, not necessarily the current one; the
// live current-month signal is `activity`. Either is null until growth scoring has run —
// never a made-up figure.
function revenue(ctx) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireRm(ctx);
  if (capErr) return capErr;

  const businessId = ctx.auth.businessId;
  const rmName = currentRmName(ctx);
  if (!rmName) return errorResponse(409, 'rm_name_missing', 'This RM account has no rm_name set.');

  const myCspCount = rmRepository.activeCspCountFor(ctx.db, businessId, rmName);
  const businessCspCount = rmRepository.activeCspCountFor(ctx.db, businessId, null);
  const proportionalTargetInr = businessCspCount > 0
    ? Math.round((myCspCount / businessCspCount) * businessSettings.monthlyGoal(ctx.db, businessId))
    : 0;

  const planTarget = ctx.db
    .prepare('SELECT monthly_target_inr FROM rm_day_target WHERE business_id = ? AND rm_name = ? ORDER BY plan_date DESC LIMIT 1')
    .get(businessId, rmName);
  const shareInr = planTarget ? Math.round(planTarget.monthly_target_inr) : proportionalTargetInr;
  const pick = (row) => ({ growth_pct: row.growth_pct, status: row.status, rank: row.rank_in_parent });

  const c = rmRepository.growthForRm(ctx.db, { businessId, rmName, metric: 'commission' });
  const a = rmRepository.growthForRm(ctx.db, { businessId, rmName, metric: 'activity' });
  const tripped = new Set(rmRepository.tripwireCsps(ctx.db, { businessId, rmName, metric: 'commission' }));

  const commission = c && c.rm
    ? {
        month: c.month,
        ...pick(c.rm),
        rank_of: c.rm_count,
        revenue_inr: Math.round(c.rm.revenue),
        expected_inr: Math.round(c.rm.comparator),
        business_revenue_inr: c.business ? Math.round(c.business.revenue) : null,
        business_growth_pct: c.business ? c.business.growth_pct : null,
        target_progress_pct: shareInr > 0 ? Math.round((c.rm.revenue / shareInr) * 100) : null,
      }
    : null;
  const activity = a && a.rm
    ? { month: a.month, provisional: a.provisional, ...pick(a.rm), rank_of: a.rm_count, transactions: Math.round(a.rm.revenue), expected: Math.round(a.rm.comparator) }
    : null;

  const eligibility = rmRepository.commissionEligibilityForRm(ctx.db, { businessId, rmName });
  const activityByRef = new Map(((a && a.csps) || []).map((x) => [x.external_ref, x]));
  const cspRows = ((c && c.csps) || []).map((x) => ({
    external_ref: x.external_ref,
    name: x.name,
    commission_inr: Math.round(x.revenue),
    expected_inr: Math.round(x.comparator),
    growth_pct: x.growth_pct,
    status: x.status,
    declining_two_months: tripped.has(x.external_ref),
    activity_status: activityByRef.has(x.external_ref) ? activityByRef.get(x.external_ref).status : null,
  }));

  return {
    status: 200,
    body: {
      rm_name: rmName,
      csp_count: myCspCount,
      proportional_target_inr: shareInr,
      business_monthly_target_inr: businessSettings.monthlyGoal(ctx.db, businessId),
      commission,
      activity,
      declining_csp_count: cspRows.filter((x) => x.status === 'degrow').length,
      declining_two_months_count: cspRows.filter((x) => x.declining_two_months).length,
      rural_commission_eligible_count: eligibility.filter((r) => r.eligible).length,
      csps: cspRows,
    },
  };
}

// GET /api/v1/rm/plan?date= — the RM's plan for a day: today's target (per working
// day; a Sunday/holiday says so and shows the next working day's target) and the
// CSPs to call, each with why and what to tell them. Never invented: `generated`
// is false until the daily run has produced it.
function plan(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireRm(ctx);
  if (capErr) return capErr;
  const rmName = currentRmName(ctx);
  if (!rmName) return errorResponse(409, 'rm_name_missing', 'This RM account has no rm_name set.');
  const date = typeof query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date) ? query.date : todayIso();
  // camps: held today (call the CSP in the evening) and on the next working day (call the CSP today to get ready)
  return { status: 200, body: { rm_name: rmName, ...rmPlan.planForRm(ctx.db, { businessId: ctx.auth.businessId, rmName, date }), camps: catchment.campsForRm(ctx.db, ctx.auth.businessId, rmName, date) } };
}

// Shared guard for the read-only RM views below.
function rmContext(ctx) {
  const authErr = requireAuth(ctx);
  if (authErr) return { err: authErr };
  const capErr = requireRm(ctx);
  if (capErr) return { err: capErr };
  const rmName = currentRmName(ctx);
  if (!rmName) return { err: errorResponse(409, 'rm_name_missing', 'This RM account has no rm_name set.') };
  return { businessId: ctx.auth.businessId, rmName };
}

// GET /api/v1/rm/history?days=30 — every recent day's calls with the outcome and note the RM recorded.
function history(ctx, query = {}) {
  const c = rmContext(ctx);
  if (c.err) return c.err;
  const days = Math.min(90, Math.max(1, Number(query.days) || 30));
  return { status: 200, body: { rm_name: c.rmName, ...rmHistory.historyForRm(ctx.db, { businessId: c.businessId, rmName: c.rmName, today: todayIso(), days }) } };
}

// GET /api/v1/rm/csps — all of this RM's CSPs with this month's picture and the last contact.
function csps(ctx) {
  const c = rmContext(ctx);
  if (c.err) return c.err;
  return { status: 200, body: { rm_name: c.rmName, ...rmHistory.cspsForRm(ctx.db, { businessId: c.businessId, rmName: c.rmName }) } };
}

// GET /api/v1/rm/csp?ref= — one CSP's call history (404 unless the CSP is this RM's own).
function cspDetail(ctx, query = {}) {
  const c = rmContext(ctx);
  if (c.err) return c.err;
  const d = rmHistory.cspDetail(ctx.db, { businessId: c.businessId, rmName: c.rmName, ref: query.ref });
  return d ? { status: 200, body: d } : errorResponse(404, 'not_found', 'No such CSP in your list.');
}

// POST /api/v1/rm/ask { question, last_ref? } — a question about one of the RM's own CSPs in plain
// words; the answer is built only from stored data (see ask.js). Never reaches another RM's CSPs.
function ask(ctx, body = {}) {
  const c = rmContext(ctx);
  if (c.err) return c.err;
  if (typeof body.question !== 'string') return errorResponse(422, 'validation_error', 'question is required.');
  const open = ctx.openSource || (() => mappedSource(ctx.db, c.businessId));
  const { sourceDb } = open();
  try {
    const out = rmAsk.ask(ctx.db, sourceDb || null, { businessId: c.businessId, rmName: c.rmName, question: body.question, lastRef: typeof body.last_ref === 'string' ? body.last_ref : null, nowMs: ctx.nowMs });
    return { status: 200, body: out };
  } finally {
    try {
      if (sourceDb) sourceDb.close();
    } catch {
      /* already closed */
    }
  }
}

// POST /api/v1/rm/plan/outcome { id, status: done|unreachable|promised|open, note? }
function planOutcome(ctx, body = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireRm(ctx);
  if (capErr) return capErr;
  const rmName = currentRmName(ctx);
  if (!rmName) return errorResponse(409, 'rm_name_missing', 'This RM account has no rm_name set.');
  const r = rmPlan.recordOutcome(ctx.db, { businessId: ctx.auth.businessId, rmName, id: body.id, status: body.status, note: body.note });
  if (r.error === 'not found') return errorResponse(404, 'not_found', 'No such call in your plan.');
  if (r.error) return errorResponse(422, 'validation_error', r.error);
  return { status: 200, body: r };
}

// POST /api/v1/rm/camp { id, status: done|skipped|planned, accounts?, enrolments?, note? } — only the RM's own camps
function campOutcome(ctx, body = {}) {
  const c = rmContext(ctx);
  if (c.err) return c.err;
  const r = catchment.recordCamp(ctx.db, c.businessId, c.rmName, body);
  if (r.error === 'not found') return errorResponse(404, 'not_found', 'No such camp in your plan.');
  if (r.error) return errorResponse(422, 'validation_error', 'status must be done, skipped or planned.');
  return { status: 200, body: r };
}

module.exports = {
  BUSINESS_MONTHLY_TARGET_INR,
  campOutcome,
  listAccounts,
  resetPassword,
  plan,
  planOutcome,
  history,
  csps,
  cspDetail,
  ask,
  provisionAccounts,
  callList,
  revenue,
};
