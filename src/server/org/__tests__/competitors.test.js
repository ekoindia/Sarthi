'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const competitors = require('../competitors');

test('every competitor entry says what is known, why it matters, how sure it is and where it was read; nothing is a bare claim', () => {
  const r = competitors.build();
  assert.match(r.researched_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(r.items.length >= 3);
  for (const x of r.items) {
    assert.ok(x.who && x.what && x.why_it_matters && x.sure, x.who);
    assert.ok(x.sources.length >= 1 && x.sources.every((u) => /^https:\/\//.test(u)), `${x.who} needs a source link`);
  }
});

test('an entry whose detail could not be read is marked low confidence and says so', () => {
  const bls = competitors.build().items.find((x) => /BLS/.test(x.who));
  assert.match(bls.sure, /^low/);
  assert.match(bls.what, /NOT confirmed/);
});
