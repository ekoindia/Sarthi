'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { backups, CHECKS } = require('../checks');

const NOW = Date.parse('2026-10-19T08:00:00Z');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
const file = path.join(dir, 'backup_status.json');
const good = { status: 'ok', at: '2026-10-19T08:00:40+05:30', file: 'app-2026-10-19-0200.db', bytes: 605_000_000, live_bytes: 615_000_000, integrity: 'ok' };
const run = (obj) => { fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj)); return backups({ nowMs: NOW, backupStatusPath: file }); };

test('a recent, complete backup that passed its integrity check raises nothing', () => {
  assert.deepEqual(run(good), []);
});

test('no report yet is only a warning (so the first night after rollout is not an alarm); a damaged report is a warning too', () => {
  const none = backups({ nowMs: NOW, backupStatusPath: path.join(dir, 'missing.json') });
  assert.deepEqual(none.map((p) => [p.key, p.severity]), [['backup_unknown', 'warn']]);
  assert.deepEqual(run('{not json').map((p) => p.key), ['backup_unreadable']);
});

test('a failed backup, an old one, a failed integrity check and a too-small file are each critical, with the reason', () => {
  const failed = run({ ...good, status: 'failed', detail: 'database is locked' });
  assert.ok(failed.some((p) => p.key === 'backup_failed' && p.severity === 'crit' && /locked/.test(p.detail)));
  const stale2 = run({ ...good, at: '2026-10-19T02:00:40+05:30' }); // 11.5 hours old: more than the 9 allowed for a 6-hourly backup
  assert.deepEqual(stale2.map((p) => p.key), ['backup_stale']);
  assert.match(stale2[0].detail, /hours old/);
  const corrupt = run({ ...good, integrity: 'row 5 missing from index' });
  assert.deepEqual(corrupt.map((p) => p.key), ['backup_integrity']);
  const small = run({ ...good, bytes: 90_000_000 });
  assert.deepEqual(small.map((p) => p.key), ['backup_small']);
  assert.ok([failed, stale2, corrupt, small].every((l) => l.every((p) => p.severity === 'crit')));
});

test('it is part of the watchdog\'s regular checks', () => {
  assert.ok(CHECKS.includes(backups));
});
