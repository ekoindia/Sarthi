'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeYielder } = require('../yield');

const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* synchronous work, like a database step */ } };

test('the yielder lets the event loop run once a slice of work has gone by, and not before', async () => {
  let clock = 0;
  const slept = [];
  const y = makeYielder({ sliceMs: 100, pauseMs: 25, now: () => clock, sleep: async (ms) => { slept.push(ms); } });
  clock = 50;
  assert.equal(await y(), false, 'still inside the slice');
  clock = 100;
  assert.equal(await y(), true, 'slice used up: it pauses');
  assert.deepEqual(slept, [25]);
  clock = 150;
  assert.equal(await y(), false, 'a new slice has started');
});

test('a loop of synchronous steps without it starves a timer; with it the timer fires in the middle', async () => {
  const run = async (yielder) => {
    let firedAtStep = null;
    let step = 0;
    setTimeout(() => { firedAtStep = step; }, 0);
    for (step = 1; step <= 30; step += 1) { busy(5); if (yielder) await yielder(); else await Promise.resolve(); }
    const fired = firedAtStep;
    await new Promise((r) => setTimeout(r, 40));
    return { fired, total: 30 };
  };
  const without = await run(null);
  assert.equal(without.fired, null, 'nothing else got a turn until the whole loop was over');
  const withIt = await run(makeYielder({ sliceMs: 20, pauseMs: 2 }));
  assert.ok(withIt.fired !== null && withIt.fired < withIt.total, `the timer ran at step ${withIt.fired} of ${withIt.total}`);
});
