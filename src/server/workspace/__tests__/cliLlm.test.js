'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCliLlm, buildPrompt, parseReply, toBlocks } = require('../cliLlm');
const { ProviderNotConfiguredError } = require('../../agent/reasoning/providers/errors');

// a stand-in for child_process.spawn: records what it was given and prints what we tell it to
function fakeSpawn({ stdout = '', code = 0, stderr = '', error = null, hang = false } = {}) {
  const calls = [];
  const spawn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let input = '';
    child.stdin = { on() {}, write: (d) => { input += d; }, end() {
      calls.push({ cmd, args, input });
      if (hang) return;
      setImmediate(() => {
        if (error) { child.emit('error', error); return; }
        if (stdout) child.stdout.emit('data', Buffer.from(stdout));
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', code);
      });
    } };
    child.kill = () => {};
    return child;
  };
  spawn.calls = calls;
  return spawn;
}
const envelope = (obj) => JSON.stringify({ type: 'result', result: typeof obj === 'string' ? obj : JSON.stringify(obj) });
const args = { system: 'You are the agent.', messages: [{ role: 'user', content: 'how many partners?' }], tools: [{ name: 'business_overview', description: 'Overview', input_schema: { type: 'object' } }] };

test('the prompt goes over stdin (never on the command line) and lists the tools and the conversation', async () => {
  const spawn = fakeSpawn({ stdout: envelope({ answer: 'There are 517.' }) });
  const llm = createCliLlm({ settings: { get: (k) => (k === 'llm.claude_cli.model' ? 'sonnet' : null) }, spawn });
  const r = await llm(args);
  assert.deepEqual(spawn.calls[0].args, ['-p', '--output-format', 'json', '--model', 'sonnet']);
  assert.ok(!spawn.calls[0].args.some((a) => a.includes('how many partners')), 'the question is not in argv');
  assert.match(spawn.calls[0].input, /You are the agent\./);
  assert.match(spawn.calls[0].input, /business_overview: Overview/);
  assert.match(spawn.calls[0].input, /how many partners\?/);
  assert.deepEqual(r.content, [{ type: 'text', text: 'There are 517.' }]);
});

test('a tool request becomes tool_use blocks the agent can run; a fenced or wrapped reply is still understood', async () => {
  let llm = createCliLlm({ settings: null, spawn: fakeSpawn({ stdout: envelope('```json\n{"tool_calls":[{"name":"business_overview","input":{"business_id":"b1"}}]}\n```') }) });
  let r = await llm(args);
  assert.equal(r.content[0].type, 'tool_use');
  assert.equal(r.content[0].name, 'business_overview');
  assert.deepEqual(r.content[0].input, { business_id: 'b1' });
  assert.ok(r.content[0].id.startsWith('cli_'));
  llm = createCliLlm({ settings: null, spawn: fakeSpawn({ stdout: envelope('Sure! {"answer":"Done."} Hope that helps.') }) });
  r = await llm(args);
  assert.deepEqual(r.content, [{ type: 'text', text: 'Done.' }]);
});

test('plain prose from the CLI is shown as the answer instead of being lost', async () => {
  const llm = createCliLlm({ settings: null, spawn: fakeSpawn({ stdout: envelope('I could not find that.') }) });
  assert.deepEqual((await llm(args)).content, [{ type: 'text', text: 'I could not find that.' }]);
});

test('earlier tool calls and results, and attached pictures, are written into the transcript in words', () => {
  const p = buildPrompt({
    system: 's', tools: [],
    messages: [
      { role: 'user', content: [{ type: 'image', source: {} }, { type: 'text', text: '[Attached file: a.csv]\nx,y' }, { type: 'text', text: 'look' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'run_sql', input: { sql: 'select 1' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"rows":1}' }] },
    ],
  });
  assert.match(p, /a picture was attached but could not be passed on/);
  assert.match(p, /\[Attached file: a\.csv\]\nx,y/);
  assert.match(p, /called the tool run_sql with \{"sql":"select 1"\}/);
  assert.match(p, /result of run_sql: \{"rows":1\}/);
});

test('not installed, not signed in, too slow and failing CLIs each give a plain error', async () => {
  const gone = createCliLlm({ settings: null, spawn: fakeSpawn({ error: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) }) });
  await assert.rejects(() => gone(args), (e) => e instanceof ProviderNotConfiguredError && /not installed on the server/.test(e.message));
  const out = createCliLlm({ settings: null, spawn: fakeSpawn({ code: 1, stderr: 'Please log in first' }) });
  await assert.rejects(() => out(args), (e) => e instanceof ProviderNotConfiguredError && /not signed in/.test(e.message));
  const bad = createCliLlm({ settings: null, spawn: fakeSpawn({ code: 2, stderr: 'boom' }) });
  await assert.rejects(() => bad(args), /stopped with an error \(code 2\)/);
});

test('parseReply and toBlocks handle empty and odd replies', () => {
  assert.deepEqual(toBlocks(parseReply('')), [{ type: 'text', text: 'Done.' }]);
  assert.equal(toBlocks(parseReply(envelope({ tool_calls: [] })))[0].type, 'text');
});

test('a picture is handed to the CLI as a file it may only read, and the temp folder is removed afterwards', async () => {
  const fs = require('node:fs');
  const sp = fakeSpawn({ stdout: envelope('{"answer":"ok"}') });
  let seen = null;
  const inner = sp;
  const spawn = (cmd, a, o) => { const i = a.indexOf('--add-dir'); if (i >= 0) seen = { dir: a[i + 1], files: fs.readdirSync(a[i + 1]), cwd: o && o.cwd }; return inner(cmd, a, o); };
  spawn.calls = inner.calls;
  const llm = createCliLlm({ settings: null, spawn });
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  await llm({ system: 's', tools: [], messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }, { type: 'text', text: 'what is this' }] }] });
  assert.deepEqual(seen.files, ['attachment_1.png']);
  assert.equal(seen.cwd, seen.dir);
  const call = sp.calls[0];
  assert.ok(call.args.includes('--allowedTools') && call.args.includes('Read'));
  assert.match(call.args[call.args.indexOf('--disallowedTools') + 1], /Bash/);
  assert.match(call.input, /read the file attachment_1\.png/);
  assert.equal(fs.existsSync(seen.dir), false);
});

test('the Workspace picks the Claude CLI when the app is offline but the CLI path is set, and keeps an explicit choice', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'agent.js'), 'utf8');
  assert.match(src, /wide !== 'offline'/);
  assert.match(src, /get\('llm\.claude_cli\.path'\) \? 'claude_cli'/);
});
