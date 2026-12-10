'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { VARIANTS, VARIANTS_BY_KEY, pickVariant, score } = require('../variants');

test('there are 7 distinct real variants, each with a distinct encouragement line', () => {
  assert.equal(VARIANTS.length, 7);
  const encouragements = new Set(VARIANTS.map((v) => v.encouragement));
  assert.equal(encouragements.size, 7);
  for (const v of VARIANTS) {
    assert.equal(typeof v.encouragement, 'string');
    assert.ok(v.encouragement.length > 0);
  }
});

test('VARIANTS_BY_KEY indexes every variant by its key', () => {
  for (const v of VARIANTS) assert.equal(VARIANTS_BY_KEY[v.key], v);
});

test('score gives an untried variant a real, non-zero baseline (Laplace prior), never 0', () => {
  assert.equal(score(undefined), 0.5); // (0+1)/(0+2)
  assert.equal(score({ sent: 0, progressed: 0 }), 0.5);
});

test('score rewards a real higher progressed-rate, not just more sends', () => {
  const strong = score({ sent: 10, progressed: 8 }); // ~0.75
  const weak = score({ sent: 10, progressed: 1 }); // ~0.18
  assert.ok(strong > weak);
});

test('score does not let one early lucky hit permanently max out at 1.0', () => {
  const oneForOne = score({ sent: 1, progressed: 1 }); // (1+1)/(1+2) = 0.667, not 1.0
  assert.ok(oneForOne < 1);
  assert.ok(oneForOne < score({ sent: 20, progressed: 19 })); // real sustained track record wins
});

test('pickVariant is greedy (picks the best-scoring variant) when the explore roll misses', () => {
  const stats = { v3: { sent: 20, progressed: 18 } }; // clearly best; everything else untried
  const rand = () => 0.99; // always above EXPLORE_RATE — never explores
  assert.equal(pickVariant(stats, rand), 'v3');
});

test('pickVariant explores (any variant, not just the current best) when the roll hits the explore band', () => {
  const stats = { v1: { sent: 50, progressed: 49 } }; // v1 clearly best on real data
  // First rand() call decides explore-or-not (< 0.15 == explore); second picks the index.
  const calls = [0.01, 0.99]; // explore, then pick the LAST variant (index 6 = v7)
  let i = 0;
  const rand = () => calls[i++];
  assert.equal(pickVariant(stats, rand), 'v7');
});

test('pickVariant never throws and always returns a real variant key on an empty stats object', () => {
  const key = pickVariant({}, () => 0.5);
  assert.ok(VARIANTS_BY_KEY[key]);
});
