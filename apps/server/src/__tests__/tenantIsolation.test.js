'use strict';

// Tenant-isolation guard. The tenant is a `business`. Every table must be one of:
//   1. scoped      — has a business_id column, or reaches one through its foreign keys (a child row of a scoped parent);
//   2. GLOBAL      — deliberately shared across businesses (reason written next to it);
//   3. KNOWN_GAPS  — not scoped yet. Each one is a to-do for productization item 8; the list must only shrink.
// A NEW table that is none of these fails this test, so tenant scoping cannot be forgotten.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');

const GLOBAL = {
  business: 'the tenant itself',
  _migrations: 'schema bookkeeping',
  app_setting: 'platform-wide settings (LLM provider/model), not business data',
  job_schedule_state: 'scheduler clock per job name, no business data',
  ops_watchdog_run: 'platform health check runs, no business data',
  user: 'people who can sign in; their business access is granted elsewhere',
  user_audit_log: 'platform audit trail of user changes',
  login_attempt: 'failed sign-ins per account name typed; accounts are platform-wide, not business data',
};

// child rows tied to a scoped parent by a plain column (no declared foreign key): child -> parent table
const CHILD_OF = {
  workspace_message: 'workspace_session',
  workspace_run: 'workspace_session',
  workspace_step: 'workspace_run',
  workspace_member: 'workspace_session',
  workspace_invite_email: 'workspace_session',
  workspace_proposal: 'workspace_session',
  workspace_attachment: 'workspace_session',
  campaign_call_question: 'campaign_call',
};

const KNOWN_GAPS = {
  csp_branch: 'CSP/branch directory keyed by CSP code only, shared by every business',
};

test('every table is tenant-scoped, deliberately global, or a documented gap', () => {
  const db = openDb(':memory:');
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name);

  const hasBusinessId = (t) => db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'business_id');
  const parents = (t) => [...db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.table), ...(CHILD_OF[t] ? [CHILD_OF[t]] : [])];
  const scoped = (t, seen = new Set()) => {
    if (seen.has(t)) return false;
    seen.add(t);
    return hasBusinessId(t) || parents(t).some((p) => scoped(p, seen));
  };

  const unclassified = tables.filter((t) => !scoped(t) && !(t in GLOBAL) && !(t in KNOWN_GAPS));
  assert.deepEqual(
    unclassified,
    [],
    `These tables have no business_id and are not in GLOBAL or KNOWN_GAPS: ${unclassified.join(', ')}. ` +
      'Add a business_id (a migration) or, if it is truly shared, list it in GLOBAL with the reason.'
  );

  // the allowlists must not go stale: a table listed there must exist and must not already be scoped
  for (const t of [...Object.keys(GLOBAL), ...Object.keys(KNOWN_GAPS)]) {
    assert.ok(tables.includes(t), `${t} is listed but no longer exists — remove it from the list`);
  }
  for (const t of Object.keys(KNOWN_GAPS)) {
    assert.ok(!scoped(t), `${t} is now tenant-scoped — remove it from KNOWN_GAPS`);
  }
});
