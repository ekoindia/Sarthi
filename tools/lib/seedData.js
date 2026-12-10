'use strict';

// First-run seed: sample business, a business_admin login, a labeled operator, a handful
// of micro-entrepreneurs/products/goals, and Achievement history that produces non-trivial
// (not all-zero) progress. Spec: docs/runbooks/first-run-seed.md.
//
// Scope note: this module lives entirely under scripts/ (this track's owned directory) and
// only *requires* (never edits) the entity repositories other tracks own — it writes
// exclusively through their existing find-or-create/create functions, never a hand-rolled
// INSERT, per docs/runbooks/first-run-seed.md §2 and docs/architecture/data-architecture.md §4.2.

const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const src = (p) => path.join(ROOT, 'apps', 'server', 'src', p);

const businesses = require(src('entities/businesses/repository'));
const users = require(src('entities/users/repository'));
const password = require(src('entities/users/password'));
const products = require(src('entities/products/repository'));
const microEntrepreneurs = require(src('entities/microEntrepreneurs/repository'));
const goals = require(src('entities/goals/repository'));
const achievements = require(src('entities/achievements/repository'));
const rollup = require(src('entities/achievements/rollup'));

const ACTOR = 'system:seed';

const SAMPLE_BUSINESS_EXTERNAL_REF = 'sample-business';

const ADMIN_EMAIL = 'admin@sample-business.example';
const ADMIN_PASSWORD = 'ChangeMe!Sample2026';
const OPERATOR_EMAIL = 'operator@sample-business.example';
const OPERATOR_PASSWORD = 'ChangeMe!Operator2026';

// --- date helpers — relative to "today" at seed-run time, per docs/runbooks/first-run-seed.md §3's
// note: keep the *relative* spacing rather than hard-coding absolute dates, so demo data
// still looks live at install time instead of showing an obviously stale month. -----------
function toIsoDate(d) {
  return d.toISOString().slice(0, 10);
}

function daysAgo(base, n) {
  const d = new Date(base.getTime());
  d.setUTCDate(d.getUTCDate() - n);
  return toIsoDate(d);
}

function daysFromNow(base, n) {
  return daysAgo(base, -n);
}

function firstOfMonth(base) {
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  return toIsoDate(d);
}

// --- §1 fresh-install detection --------------------------------------------------------
function detectMode(db) {
  const sample = businesses.findByExternalRef(db, SAMPLE_BUSINESS_EXTERNAL_REF);
  if (sample) return { mode: 'top_up', business: sample };
  const count = db.prepare('SELECT COUNT(*) AS n FROM business').get().n;
  if (count > 0) return { mode: 'skip', business: null };
  return { mode: 'fresh_install', business: null };
}

// --- §3.1 business ------------------------------------------------------------------
function ensureBusiness(db) {
  const existing = businesses.findByExternalRef(db, SAMPLE_BUSINESS_EXTERNAL_REF);
  if (existing) return { row: existing, created: false };
  const row = businesses.create(
    db,
    {
      external_ref: SAMPLE_BUSINESS_EXTERNAL_REF,
      name: 'Sample Business',
      status: 'active',
      default_currency: 'INR',
      default_timezone: 'Asia/Kolkata',
      default_locale: 'en-IN',
      contact_email: 'ops@sample-business.example',
      notes: 'Seed data — created by first-run setup for demo/dev purposes. Safe to delete once real business data exists.',
      nudge_frequency_cap: null,
      default_channels_allowed: ['sms', 'whatsapp', 'email', 'call'],
    },
    ACTOR
  );
  return { row, created: true };
}

// --- §3.2 users (business_admin + operator) ------------------------------------------
function ensureUser(db, { id, businessId, role, email, plainPassword }) {
  const existing = users.findByEmail(db, email);
  if (existing) return { row: existing, created: false };
  const row = users.create(db, {
    id,
    businessId,
    role,
    email,
    passwordHash: password.hash(plainPassword),
    actorId: ACTOR,
  });
  return { row, created: true };
}

// --- §3.3 products/activities ---------------------------------------------------------
const PRODUCT_SEEDS = [
  {
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    description: 'Aadhaar-enabled cash-out transactions processed on behalf of customers.',
  },
  {
    external_ref: 'KYC-DOC',
    name: 'KYC Document Submission',
    kind: 'activity',
    default_metric: 'doc_submitted',
    default_unit: 'boolean',
    description: 'Submission of pending KYC documentation for onboarding/renewal.',
  },
  {
    external_ref: 'ONBOARD-TRAINING',
    name: 'Customer Onboarding Training',
    kind: 'activity',
    default_metric: 'training_completed',
    default_unit: 'count',
    description: 'Completion of the partner onboarding training modules.',
  },
];

function ensureProducts(db, businessId) {
  const byRef = {};
  let createdCount = 0;
  for (const seed of PRODUCT_SEEDS) {
    let row = products.findByExternalRef(db, businessId, seed.external_ref);
    if (!row) {
      row = products.insert(
        db,
        {
          business_id: businessId,
          external_ref: seed.external_ref,
          name: seed.name,
          kind: seed.kind,
          default_metric: seed.default_metric,
          default_unit: seed.default_unit,
          description: seed.description,
          is_active: true,
        },
        ACTOR,
        Date.now()
      );
      createdCount += 1;
    }
    byRef[seed.external_ref] = row;
  }
  return { byRef, createdCount };
}

// --- §3.4 micro-entrepreneurs -----------------------------------------------------------
function meSeeds() {
  return [
    {
      external_ref: 'ME-AEPS-10293',
      full_name: 'Rekha Sharma',
      phone_e164: '+919812345001',
      email: null,
      whatsapp_opt_in: true,
      sms_opt_in: true,
      email_opt_in: false,
      call_opt_in: false,
      preferred_channel: 'whatsapp',
      preferred_language: 'hi-IN',
      status: 'active',
      tenure_start: '2025-11-04',
      geo_state: 'Bihar',
      geo_city: 'Patna',
      tier: 'Gold',
      quiet_hours: null,
      tags: ['high-potential', 'aeps'],
    },
    {
      external_ref: 'ME-KYC-20441',
      full_name: 'Ramesh Kumar',
      phone_e164: '+919812345002',
      email: null,
      whatsapp_opt_in: false,
      sms_opt_in: true,
      email_opt_in: false,
      call_opt_in: false,
      preferred_channel: 'sms',
      preferred_language: 'hi-IN',
      status: 'active',
      tenure_start: '2026-02-10',
      geo_state: 'Uttar Pradesh',
      geo_city: 'Lucknow',
      tier: 'Silver',
      quiet_hours: null,
      tags: ['new-partner'],
    },
    {
      external_ref: 'ME-TRN-30112',
      full_name: 'Sunita Devi',
      phone_e164: '+919812345003',
      email: 'sunita.devi@example.com',
      whatsapp_opt_in: true,
      sms_opt_in: false,
      email_opt_in: true,
      call_opt_in: false,
      preferred_channel: 'whatsapp',
      preferred_language: 'hi-IN',
      status: 'active',
      tenure_start: '2025-06-18',
      geo_state: 'Madhya Pradesh',
      geo_city: 'Bhopal',
      tier: 'Gold',
      quiet_hours: null,
      tags: ['trainer-track'],
    },
    {
      external_ref: 'ME-AEPS-40876',
      full_name: 'Arvind Singh',
      phone_e164: '+919812345004',
      email: null,
      whatsapp_opt_in: false,
      sms_opt_in: true,
      email_opt_in: false,
      call_opt_in: true,
      preferred_channel: 'call',
      preferred_language: 'en-IN',
      status: 'active',
      tenure_start: '2026-05-01',
      geo_state: 'Bihar',
      geo_city: 'Gaya',
      tier: 'Silver',
      quiet_hours: null,
      tags: ['at-risk'],
    },
  ];
}

function ensureMicroEntrepreneurs(db, businessId) {
  const byRef = {};
  let createdCount = 0;
  for (const seed of meSeeds()) {
    let row = microEntrepreneurs.findByExternalRef(db, businessId, seed.external_ref);
    if (!row) {
      const { tags, ...normalized } = seed;
      row = microEntrepreneurs.create(db, {
        businessId,
        normalized: { ...normalized, tags },
        actorId: ACTOR,
      });
      createdCount += 1;
    }
    byRef[seed.external_ref] = row;
  }
  return { byRef, createdCount };
}

// --- §3.5 goals (both lifecycle types) + §3.6 achievements -----------------------------
// value_in_paise/value_raw: inr-unit amounts are stored in minor units (paise), per
// docs/runbooks/first-run-seed.md §3.5's target_value examples and the platform-wide "money is
// integer minor units, never floats" convention.
function goalSeeds(today) {
  const monthStart = firstOfMonth(today);
  return [
    {
      external_ref: 'G-AEPS-88',
      meRef: 'ME-AEPS-10293',
      productRef: 'AEPS-CASHOUT',
      title: '₹50,000 AePS GTV — Jul 2026',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      unit: 'inr',
      target_value: 5000000,
      direction: 'increase',
      period: 'monthly',
      period_anchor_day: 1,
      recurs_until: null,
      due_date: null,
      starts_on: monthStart,
      status: 'active',
      priority: 'high',
      baseline_value: 0,
      baseline_as_of: monthStart,
      achievements: [
        { occurred_on: daysAgo(today, 23), value: 800000 },
        { occurred_on: daysAgo(today, 16), value: 1000000 },
        { occurred_on: daysAgo(today, 9), value: 700000 },
        { occurred_on: daysAgo(today, 3), value: 900000 },
      ],
    },
    {
      external_ref: 'G-KYC-5',
      meRef: 'ME-KYC-20441',
      productRef: 'KYC-DOC',
      title: 'Complete Pending KYC Re-verification',
      goal_type: 'one_time',
      metric: 'doc_submitted',
      unit: 'boolean',
      target_value: 1,
      direction: 'increase',
      period: null,
      period_anchor_day: null,
      recurs_until: null,
      due_date: daysFromNow(today, 18),
      starts_on: daysAgo(today, 8),
      status: 'active',
      priority: 'urgent',
      baseline_value: null,
      baseline_as_of: null,
      achievements: [],
    },
    {
      external_ref: 'G-TRN-12',
      meRef: 'ME-TRN-30112',
      productRef: 'ONBOARD-TRAINING',
      title: '5 Training Modules Completed — Jul 2026',
      goal_type: 'monthly_recurring',
      metric: 'training_completed',
      unit: 'count',
      target_value: 5,
      direction: 'increase',
      period: 'monthly',
      period_anchor_day: 1,
      recurs_until: null,
      due_date: null,
      starts_on: monthStart,
      status: 'active',
      priority: 'normal',
      baseline_value: 0,
      baseline_as_of: monthStart,
      achievements: [
        { occurred_on: daysAgo(today, 20), value: 1 },
        { occurred_on: daysAgo(today, 13), value: 1 },
        { occurred_on: daysAgo(today, 6), value: 1 },
      ],
    },
    {
      external_ref: 'G-AEPS-77',
      meRef: 'ME-AEPS-40876',
      productRef: 'AEPS-CASHOUT',
      title: '₹20,000 AePS Onboarding Milestone',
      goal_type: 'one_time',
      metric: 'txn_value',
      unit: 'inr',
      target_value: 2000000,
      direction: 'increase',
      period: null,
      period_anchor_day: null,
      recurs_until: null,
      due_date: daysFromNow(today, 2),
      starts_on: monthStart,
      status: 'active',
      priority: 'high',
      baseline_value: null,
      baseline_as_of: null,
      achievements: [
        { occurred_on: daysAgo(today, 18), value: 300000 },
        { occurred_on: daysAgo(today, 8), value: 200000 },
      ],
    },
  ];
}

function ensureGoalsAndAchievements(db, businessId, meByRef, productByRef, today) {
  let goalsCreated = 0;
  let achievementsWritten = 0;
  for (const seed of goalSeeds(today)) {
    let goal = goals.findByExternalRef(db, businessId, seed.external_ref);
    if (!goal) {
      goal = goals.create(
        db,
        {
          external_ref: seed.external_ref,
          micro_entrepreneur_id: meByRef[seed.meRef].id,
          product_activity_id: productByRef[seed.productRef].id,
          title: seed.title,
          goal_type: seed.goal_type,
          metric: seed.metric,
          target_value: seed.target_value,
          unit: seed.unit,
          baseline_value: seed.baseline_value,
          baseline_as_of: seed.baseline_as_of,
          direction: seed.direction,
          period: seed.period,
          period_anchor_day: seed.period_anchor_day,
          recurs_until: seed.recurs_until,
          due_date: seed.due_date,
          starts_on: seed.starts_on,
          status: seed.status,
          priority: seed.priority,
        },
        businessId,
        ACTOR
      );
      goalsCreated += 1;
    }

    for (const ach of seed.achievements) {
      const periodKey = rollup.periodKeyFor(goal, ach.occurred_on);
      const { wasUpdate } = achievements.upsert(
        db,
        goal,
        {
          occurred_on: ach.occurred_on,
          value: ach.value,
          value_kind: 'delta',
          unit: seed.unit,
          period_key: periodKey,
          source: 'manual',
          note: null,
        },
        ACTOR
      );
      if (!wasUpdate) achievementsWritten += 1;
    }
  }
  return { goalsCreated, achievementsWritten };
}

// seedSampleData(db) -> summary. Idempotent per docs/runbooks/first-run-seed.md §2: safe to call
// on every boot. Never touches a business other than the one it created/found itself.
function seedSampleData(db, { now = new Date() } = {}) {
  const { mode } = detectMode(db);
  if (mode === 'skip') {
    return { mode, printCredentials: false };
  }

  const { row: business, created: businessCreated } = ensureBusiness(db);

  const { row: admin, created: adminCreated } = ensureUser(db, {
    id: 'user_sample_admin',
    businessId: business.id,
    role: 'business_admin',
    email: ADMIN_EMAIL,
    plainPassword: ADMIN_PASSWORD,
  });
  const { row: operator, created: operatorCreated } = ensureUser(db, {
    id: 'user_sample_operator',
    businessId: null,
    role: 'operator',
    email: OPERATOR_EMAIL,
    plainPassword: OPERATOR_PASSWORD,
  });

  const { byRef: productByRef, createdCount: productsCreated } = ensureProducts(db, business.id);
  const { byRef: meByRef, createdCount: meCreated } = ensureMicroEntrepreneurs(db, business.id);
  const { goalsCreated, achievementsWritten } = ensureGoalsAndAchievements(
    db,
    business.id,
    meByRef,
    productByRef,
    now
  );

  return {
    mode,
    business,
    admin,
    operator,
    counts: {
      products: productsCreated,
      microEntrepreneurs: meCreated,
      goals: goalsCreated,
      achievements: achievementsWritten,
    },
    // Only true the very first time the sample admin row is created — never printed
    // again on a top-up run (docs/runbooks/first-run-seed.md §3.2).
    printCredentials: businessCreated && adminCreated && operatorCreated,
    credentials: {
      admin: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      operator: { email: OPERATOR_EMAIL, password: OPERATOR_PASSWORD },
    },
  };
}

module.exports = { seedSampleData, detectMode, SAMPLE_BUSINESS_EXTERNAL_REF };
