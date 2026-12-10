'use strict';

// A minimal in-memory implementation of the store interface documented at the top of
// ../runContextRefresh.js — enough to exercise the orchestrator's real behavior
// end-to-end without a database. Not shipped as the production adapter (that is the
// ports/sqliteDataStore.js track's job); this is test-only scaffolding for this track.

let SEQ = 0;

class FakeStore {
  constructor() {
    this.mes = new Map(); // id -> { id, business_id, ...fields, deleted_at, status }
    this.goalsByMe = new Map(); // meId -> Goal[]
    this.eventsByGoal = new Map(); // goalId -> ProgressEvent[]
    this.snapshots = new Map(); // meId -> row
    this.runs = new Map(); // id -> row
  }

  putMe(me) {
    this.mes.set(me.id, me);
    if (!this.goalsByMe.has(me.id)) this.goalsByMe.set(me.id, []);
    return me;
  }
  putGoal(meId, goal) {
    const list = this.goalsByMe.get(meId) || [];
    list.push(goal);
    this.goalsByMe.set(meId, list);
    if (!this.eventsByGoal.has(goal.id)) this.eventsByGoal.set(goal.id, []);
    return goal;
  }
  putEvent(goalId, event) {
    const list = this.eventsByGoal.get(goalId) || [];
    list.push(event);
    this.eventsByGoal.set(goalId, list);
    return event;
  }

  listActiveMicroEntrepreneurs({ businessId, meId } = {}) {
    return [...this.mes.values()]
      .filter((m) => !m.deleted_at && m.status === 'active')
      .filter((m) => !businessId || m.business_id === businessId)
      .filter((m) => !meId || m.id === meId)
      .filter((m) => (this.goalsByMe.get(m.id) || []).some((g) => !g.deleted_at && g.status === 'active'))
      .sort((a, b) => (a.business_id + a.id).localeCompare(b.business_id + b.id));
  }
  listActiveGoalsForMe(meId) {
    return (this.goalsByMe.get(meId) || []).filter((g) => !g.deleted_at && g.status === 'active');
  }
  listProgressEventsForGoal(goalId) {
    return this.eventsByGoal.get(goalId) || [];
  }
  getMeContextSnapshot(meId) {
    return this.snapshots.get(meId) || null;
  }
  upsertMeContextSnapshot(row) {
    const now = ++SEQ;
    const existing = this.snapshots.get(row.micro_entrepreneur_id);
    const merged = { created_at: existing ? existing.created_at : now, ...existing, ...row, updated_at: now };
    this.snapshots.set(row.micro_entrepreneur_id, merged);
    return merged;
  }
  insertContextRefreshRun(row) {
    const id = row.id || `run-${++SEQ}`;
    const stored = { ...row, id, created_at: ++SEQ };
    this.runs.set(id, stored);
    return stored;
  }
  updateContextRefreshRun(id, fields) {
    const existing = this.runs.get(id);
    if (!existing) throw new Error(`no such run ${id}`);
    const merged = { ...existing, ...fields };
    this.runs.set(id, merged);
    return merged;
  }
  getActiveContextRefreshRun({ scope, businessId, meId } = {}) {
    for (const run of this.runs.values()) {
      if (run.status !== 'running') continue;
      const overlaps =
        run.scope === 'platform' ||
        scope === 'platform' ||
        (run.scope === 'business' && scope === 'business' && run.business_id === businessId) ||
        (run.scope === 'business' && scope === 'micro_entrepreneur' && run.business_id === businessId) ||
        (run.scope === 'micro_entrepreneur' && scope === 'business' && run.business_id === businessId) ||
        (run.scope === 'micro_entrepreneur' && scope === 'micro_entrepreneur' && run.micro_entrepreneur_id === meId);
      if (overlaps) return run;
    }
    return null;
  }
}

class FakeEngine {
  constructor() {
    this.dirty = new Set();
    this.drainCalls = [];
  }
  markDirty(goalId) {
    this.dirty.add(goalId);
  }
  async drain(asOf) {
    this.drainCalls.push({ asOf, ids: [...this.dirty] });
    this.dirty.clear();
    return [];
  }
}

module.exports = { FakeStore, FakeEngine };
