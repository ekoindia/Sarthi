'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { claudeCliProvider, parseCliOutput } = require('./claudeCli');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');
const { makeBundle, makeToolInput, fakeSettings, testConfig } = require('./__tests__/testFixtures');

// Build a fake `spawn` that scripts one child per invocation. `script(args)` returns
// { stdout, stderr, code, error }; the returned child emits data then closes on next tick.
// `calls` (optional) records every (cmd, args, opts) triple the adapter passes to spawn.
function fakeSpawn(script, calls) {
  return function spawn(cmd, args, opts) {
    const call = { cmd, args, opts, stdin: '' };
    if (calls) calls.push(call);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.stdin = {
      write: (chunk) => {
        call.stdin += chunk;
      },
      end: () => {},
      on: () => {},
    };
    const plan = script(args, cmd);
    if (plan.throwSync) throw plan.throwSync;
    setImmediate(() => {
      if (plan.stdout) child.stdout.emit('data', Buffer.from(plan.stdout));
      if (plan.stderr) child.stderr.emit('data', Buffer.from(plan.stderr));
      if (plan.error) child.emit('error', plan.error);
      else child.emit('close', plan.code == null ? 0 : plan.code);
    });
    return child;
  };
}

test('claudeCli: configured() true when `--version` exits 0, false on ENOENT', async () => {
  const ok = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => (args[0] === '--version' ? { stdout: '1.2.3\n', code: 0 } : {})),
  });
  assert.equal(await ok.configured(), true);

  const missing = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn(() => ({ throwSync: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) })),
  });
  assert.equal(await missing.configured(), false);
});

test('claudeCli: compose() parses --output-format json envelope into a PlanDraft', async () => {
  let composeArgs;
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => {
      if (args[0] === '--version') return { stdout: '1.0.0', code: 0 };
      composeArgs = args;
      const envelope = { result: '```json\n' + JSON.stringify(makeToolInput()) + '\n```' };
      return { stdout: JSON.stringify(envelope), code: 0 };
    }),
  });
  const draft = await p.compose(makeBundle());
  assert.equal(draft.proceed, true);
  assert.equal(draft.meta.composer, 'claude_cli');
  assert.equal(draft.nudge.channel, 'whatsapp');
  // Ran in print mode with JSON output and no shell interpolation (args array).
  assert.ok(composeArgs.includes('-p'));
  assert.ok(composeArgs.includes('--output-format'));
  assert.ok(composeArgs.includes('json'));
});

test('claudeCli: non-zero exit throws ProviderCallError (never a local downgrade)', async () => {
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => (args[0] === '--version' ? { code: 0 } : { code: 1, stderr: 'auth error' })),
  });
  await assert.rejects(() => p.compose(makeBundle()), ProviderCallError);
});

test('claudeCli: unparseable output throws ProviderCallError', async () => {
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => (args[0] === '--version' ? { code: 0 } : { code: 0, stdout: 'not json at all' })),
  });
  await assert.rejects(() => p.compose(makeBundle()), ProviderCallError);
});

test('claudeCli: compose() throws NotConfigured when the CLI is absent', async () => {
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn(() => ({ throwSync: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })),
  });
  await assert.rejects(() => p.compose(makeBundle()), ProviderNotConfiguredError);
});

test('claudeCli: never puts the prompt in argv — it travels only over stdin', async () => {
  const calls = [];
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => {
      if (args[0] === '--version') return { stdout: '1.0.0', code: 0 };
      return { stdout: JSON.stringify({ result: JSON.stringify(makeToolInput()) }), code: 0 };
    }, calls),
  });
  await p.compose(makeBundle());
  const composeCall = calls.find((c) => c.args[0] === '-p');
  assert.ok(composeCall, 'expected a -p invocation');
  // shell:true is required to resolve `claude` -> `claude.cmd` on Windows; safe here
  // because every argv element is a short fixed literal, never the prompt.
  assert.equal(composeCall.opts.shell, true);
  // No argv element is the (long, arbitrary) prompt text.
  assert.ok(composeCall.args.every((a) => a.length < 100));
  // The prompt was written to stdin instead.
  assert.ok(composeCall.stdin.length > 0);
});

test('parseCliOutput: handles raw JSON, fenced JSON, and a bare result object', () => {
  const input = makeToolInput();
  assert.deepEqual(parseCliOutput(JSON.stringify({ result: JSON.stringify(input) })), input);
  assert.deepEqual(parseCliOutput(JSON.stringify({ result: '```json\n' + JSON.stringify(input) + '\n```' })), input);
  assert.equal(parseCliOutput('garbage'), null);
});
