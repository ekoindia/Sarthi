'use strict';

// Per-business settings. A setting is one of the keys below, checked on the way in; a business with no value uses the default,
// so nothing changes for an existing business until someone sets something.

const DEFAULT_MONTHLY_GOAL_INR = 1_00_00_000; // the figure this product has always been run against (SBI Kiosk)

const SPEC = {
  month_plan_in_digest: {
    default: true,
    label: 'Tell each CSP its monthly transaction target in the daily scheme message',
    parse(v) {
      if (v === true || v === 'true' || v === 1 || v === '1') return true;
      if (v === false || v === 'false' || v === 0 || v === '0') return false;
      throw bad('Say true or false.');
    },
  },
  monthly_goal_inr: {
    default: DEFAULT_MONTHLY_GOAL_INR,
    label: 'Monthly commission goal (₹)',
    parse(v) {
      const n = Number(String(v).replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1_00_000 || n > 1_00_00_00_00_000) throw bad('The monthly goal must be a whole number of rupees between ₹1 lakh and ₹1 lakh crore.');
      return n;
    },
  },
  cost_whatsapp_inr: {
    default: 0,
    label: 'Cost of one WhatsApp message (₹)',
    parse(v) {
      const n = Number(String(v).replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n) || n < 0 || n > 1000) throw bad('The WhatsApp cost must be a number from 0 to 1000 (0 means not set).');
      return Math.round(n * 100) / 100;
    },
  },
  cost_email_inr: {
    default: 0,
    label: 'Cost of one email (₹)',
    parse(v) {
      const n = Number(String(v).replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n) || n < 0 || n > 1000) throw bad('The email cost must be a number from 0 to 1000 (0 means not set).');
      return Math.round(n * 100) / 100;
    },
  },
  cost_call_inr: {
    default: 0,
    label: 'Cost of one phone call (₹)',
    parse(v) {
      const n = Number(String(v).replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n) || n < 0 || n > 1000) throw bad('The call cost must be a number from 0 to 1000 (0 means not set).');
      return Math.round(n * 100) / 100;
    },
  },
  monthly_message_limit: {
    default: 0,
    label: 'Most messages and calls to send in a month (0 = no limit)',
    parse(v) {
      const n = Number(String(v).replace(/[,\s]/g, ''));
      if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw bad('The monthly limit must be a whole number from 0 to 10,000,000 (0 means no limit).');
      return n;
    },
  },
  partner_label: {
    default: 'CSP',
    label: 'What you call one of your partners',
    parse(v) {
      const s = String(v || '').trim();
      if (!/^[\p{L}][\p{L} ]{0,19}$/u.test(s)) throw bad('Use a short word or two (letters only, up to 20 characters), for example CSP, agent or merchant.');
      return s;
    },
  },
};

function bad(message) {
  return Object.assign(new Error(message), { code: 'validation_error' });
}

function get(db, businessId) {
  const out = {};
  for (const [k, spec] of Object.entries(SPEC)) out[k] = spec.default;
  for (const r of db.prepare('SELECT key, value FROM business_setting WHERE business_id = ?').all(businessId)) {
    if (SPEC[r.key]) {
      try { out[r.key] = JSON.parse(r.value); } catch { /* a damaged value falls back to the default */ }
    }
  }
  return out;
}

function monthlyGoal(db, businessId) {
  const v = get(db, businessId).monthly_goal_inr;
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_MONTHLY_GOAL_INR;
}

// Validates the whole patch first, then writes it, so a bad value changes nothing. -> the settings now in force
function set(db, businessId, patch, by, now = Date.now()) {
  if (!patch || typeof patch !== 'object') throw bad('Send the settings to change.');
  const clean = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!SPEC[k]) throw bad(`There is no setting called "${k}".`);
    clean[k] = SPEC[k].parse(v);
  }
  const up = db.prepare('INSERT INTO business_setting (business_id, key, value, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by');
  for (const [k, v] of Object.entries(clean)) up.run(businessId, k, JSON.stringify(v), now, String(by || 'system'));
  return { changed: Object.keys(clean), settings: get(db, businessId) };
}

const describe = () => Object.entries(SPEC).map(([key, s]) => ({ key, label: s.label, default: s.default }));

module.exports = { DEFAULT_MONTHLY_GOAL_INR, SPEC, get, set, monthlyGoal, describe };
