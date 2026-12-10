'use strict';

// Independent verification of docs/llm-provider-architecture.md §9 Task (b) acceptance
// criteria not already exercised by the per-adapter test files in this directory:
//   - the repair turn (opts.repairViolation) is actually threaded into the outgoing
//     request/prompt for every REAL adapter (§2.1-§2.3 "repairMessage");
//   - all four providers return the identical PlanDraft shape, including meta.tier /
//     meta.escalation_level derived from the bundle, so the validator/repair loop works
//     unchanged for any provider (§1 design rule 3);
//   - the anthropic model choice falls back to config.models.default when the bundle has
//     no escalation.model (§2.1);
//   - a provider that is not configured NEVER produces a plan (throws, not a disguised
//     offline/local result) (§1 design rule 2, §7 rule 3).
// Uses only fetch/spawn mocks — no real keys, no network, no child process.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { anthropicProvider } = require('./anthropic');
const { openrouterProvider } = require('./openrouter');
const { claudeCliProvider } = require('./claudeCli');
const { offlineProvider } = require('./offline');
const { getProvider } = require('./index');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');
const { makeBundle, makeToolInput, fakeSecrets, fakeSettings, testConfig } = require('./__tests__/testFixtures');

function withFetch(impl, fn) {
  const original = global.fetch;
  global.fetch = impl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.fetch = original;
    });
}

function fakeSpawn(script, stdinCapture) {
  return function spawn(cmd, args) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    let stdin = '';
    child.stdin = {
      write: (chunk) => {
        stdin += chunk;
      },
      end: () => {
        if (stdinCapture) stdinCapture.value = stdin;
      },
      on: () => {},
    };
    const plan = script(args);
    if (plan.throwSync) throw plan.throwSync;
    setImmediate(() => {
      if (plan.stdout) child.stdout.emit('data', Buffer.from(plan.stdout));
      child.emit('close', plan.code == null ? 0 : plan.code);
    });
    return child;
  };
}

// --- Criterion: repair turn is threaded into the outgoing request/prompt -----------------

test('anthropic: opts.repairViolation is appended as a repair message quoting the violation', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  let sentBody;
  await withFetch(
    async (url, init) => {
      sentBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'emit_plan', input: makeToolInput() }] }) };
    },
    async () => {
      await p.compose(makeBundle(), { repairViolation: 'nudge.why cited a number not present in <facts>' });
    }
  );
  const repairMsg = sentBody.messages.find((m) => typeof m.content === 'string' && m.content.includes('nudge.why cited a number not present in <facts>'));
  assert.ok(repairMsg, 'expected a repair message quoting the violation to be sent');
});

test('openrouter: opts.repairViolation is appended to the messages array', async () => {
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'or-key' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  let sentBody;
  await withFetch(
    async (url, init) => {
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: 'emit_plan', arguments: JSON.stringify(makeToolInput()) } }] } }] }),
      };
    },
    async () => {
      await p.compose(makeBundle(), { repairViolation: 'channel not in eligible_channels' });
    }
  );
  const repairMsg = sentBody.messages.find((m) => typeof m.content === 'string' && m.content.includes('channel not in eligible_channels'));
  assert.ok(repairMsg, 'expected the repair violation text in the outgoing messages');
});

test('claudeCli: opts.repairViolation is included in the instructed prompt', async () => {
  const stdinCapture = {};
  const p = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => {
      if (args[0] === '--version') return { stdout: '1.0.0', code: 0 };
      return { stdout: JSON.stringify({ result: JSON.stringify(makeToolInput()) }), code: 0 };
    }, stdinCapture),
  });
  await p.compose(makeBundle(), { repairViolation: 'proceed=true but rationale is empty' });
  assert.ok(
    stdinCapture.value && stdinCapture.value.includes('proceed=true but rationale is empty'),
    'expected the repair violation quoted in the CLI prompt sent over stdin'
  );
});

// --- Criterion: identical PlanDraft shape across all four providers ----------------------

test('all four providers return the identical PlanDraft shape (proceed, rationale, nudge, meta.tier/escalation_level)', async () => {
  const bundle = makeBundle();

  const anthropic = anthropicProvider({ config: testConfig, secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'k' }), settings: fakeSettings() });
  const openrouter = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'k' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  const claudeCli = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn((args) => (args[0] === '--version' ? { stdout: '1.0.0', code: 0 } : { stdout: JSON.stringify({ result: JSON.stringify(makeToolInput()) }), code: 0 })),
  });
  const offline = offlineProvider();

  const drafts = {};
  await withFetch(
    async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'emit_plan', input: makeToolInput() }] }) }),
    async () => {
      drafts.anthropic = await anthropic.compose(bundle);
    }
  );
  await withFetch(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: 'emit_plan', arguments: JSON.stringify(makeToolInput()) } }] } }] }),
    }),
    async () => {
      drafts.openrouter = await openrouter.compose(bundle);
    }
  );
  drafts.claude_cli = await claudeCli.compose(bundle);
  drafts.offline = await offline.compose(bundle);

  for (const [id, draft] of Object.entries(drafts)) {
    assert.equal(typeof draft.proceed, 'boolean', `${id}: proceed must be boolean`);
    assert.equal(typeof draft.rationale, 'string', `${id}: rationale must be a string`);
    assert.ok(draft.nudge && typeof draft.nudge === 'object', `${id}: nudge must be an object`);
    assert.equal(draft.meta.composer, id, `${id}: meta.composer must identify the provider`);
    assert.equal(draft.meta.tier, bundle.escalation.tier, `${id}: meta.tier must come from bundle.escalation`);
    assert.equal(draft.meta.escalation_level, bundle.escalation.level, `${id}: meta.escalation_level must come from bundle.escalation`);
  }
});

// --- Criterion: anthropic model routing falls back to config.models.default --------------

test('anthropic: falls back to config.models.default when the bundle has no escalation.model', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'k' }),
    settings: fakeSettings(),
  });
  let sentBody;
  await withFetch(
    async (url, init) => {
      sentBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'emit_plan', input: makeToolInput() }] }) };
    },
    async () => {
      const bundle = makeBundle({ escalation: { tier: 'planner', level: 'at_risk' } }); // no .model
      const draft = await p.compose(bundle);
      assert.equal(draft.meta.model, testConfig.models.default);
    }
  );
  assert.equal(sentBody.model, testConfig.models.default);
});

// --- Criterion: an unconfigured real provider NEVER produces a plan (no disguised offline) --

test('an unconfigured real provider throws and never silently returns an offline-style draft', async () => {
  const bundle = makeBundle();
  const anthropic = anthropicProvider({ config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() });
  const openrouter = openrouterProvider({ config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() });
  const claudeCli = claudeCliProvider({
    config: testConfig,
    settings: fakeSettings(),
    spawn: fakeSpawn(() => ({ throwSync: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) })),
  });

  for (const [id, provider] of [
    ['anthropic', anthropic],
    ['openrouter', openrouter],
    ['claude_cli', claudeCli],
  ]) {
    await assert.rejects(
      () => provider.compose(bundle),
      (e) => e instanceof ProviderNotConfiguredError,
      `${id}: expected ProviderNotConfiguredError, never a fallback plan`
    );
  }
});

// --- Criterion: registry never defaults to offline for a null/unknown selection ----------

test('registry: an unset/unknown selection never resolves to the offline provider implicitly', () => {
  const deps = { config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() };
  assert.equal(getProvider(undefined, deps), null);
  assert.equal(getProvider('', deps), null);
  assert.notEqual(getProvider('offline', deps).id, undefined);
});

// --- Criterion: only Node built-ins are used (no new npm dependency) ---------------------

test('provider modules import only relative files or node: built-ins (no new npm dependency)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const files = ['anthropic.js', 'openrouter.js', 'claudeCli.js', 'offline.js', 'index.js', 'prompt.js', 'errors.js'];
  const requireRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    let m;
    while ((m = requireRe.exec(src))) {
      const spec = m[1];
      const isRelative = spec.startsWith('.') || spec.startsWith('/');
      const isNodeBuiltin = spec.startsWith('node:');
      assert.ok(isRelative || isNodeBuiltin, `${file}: unexpected non-relative, non-builtin dependency "${spec}"`);
    }
  }
});
