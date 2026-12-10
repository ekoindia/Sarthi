'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { matches } = require('../evaluator');

test('gt/gte/lt/lte compare numerically', () => {
  assert.equal(matches({ days: 10 }, [{ field: 'days', op: 'gt', value: 7 }]), true);
  assert.equal(matches({ days: 7 }, [{ field: 'days', op: 'gt', value: 7 }]), false);
  assert.equal(matches({ days: 7 }, [{ field: 'days', op: 'gte', value: 7 }]), true);
  assert.equal(matches({ days: 3 }, [{ field: 'days', op: 'lt', value: 7 }]), true);
  assert.equal(matches({ days: 7 }, [{ field: 'days', op: 'lte', value: 7 }]), true);
});

test('eq/neq compare as strings (tolerates number vs string sheet values)', () => {
  assert.equal(matches({ tier: 'gold' }, [{ field: 'tier', op: 'eq', value: 'gold' }]), true);
  assert.equal(matches({ code: 42 }, [{ field: 'code', op: 'eq', value: '42' }]), true);
  assert.equal(matches({ tier: 'gold' }, [{ field: 'tier', op: 'neq', value: 'silver' }]), true);
});

test('contains is a case-insensitive substring match', () => {
  assert.equal(matches({ text: 'Server 502 error' }, [{ field: 'text', op: 'contains', value: '502' }]), true);
  assert.equal(matches({ text: 'all good' }, [{ field: 'text', op: 'contains', value: 'ERROR' }]), false);
});

test('every condition must pass (AND), and multiple conditions combine', () => {
  const row = { days: 10, tier: 'gold' };
  assert.equal(
    matches(row, [
      { field: 'days', op: 'gt', value: 7 },
      { field: 'tier', op: 'eq', value: 'gold' },
    ]),
    true
  );
  assert.equal(
    matches(row, [
      { field: 'days', op: 'gt', value: 7 },
      { field: 'tier', op: 'eq', value: 'silver' },
    ]),
    false
  );
});

test('a missing/null field never matches, regardless of op', () => {
  assert.equal(matches({}, [{ field: 'days', op: 'gt', value: 7 }]), false);
  assert.equal(matches({ days: null }, [{ field: 'days', op: 'gt', value: 7 }]), false);
});

test('an empty or non-array conditions list never matches (no accidental match-everything)', () => {
  assert.equal(matches({ days: 10 }, []), false);
  assert.equal(matches({ days: 10 }, null), false);
});
