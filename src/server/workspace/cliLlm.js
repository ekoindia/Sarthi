'use strict';

// The Workspace agent talking through the host's logged-in Claude CLI ("Claude Subscription" in Settings) instead of an API key.
// The CLI's print mode has no tool-calling, so the loop is carried in plain JSON: the model is told which tools exist and must answer
// with ONE JSON object — either {"tool_calls":[{"name","input"}]} to use tools, or {"answer":"…"} when it is done. We turn that into the
// same shape the API returns, so the rest of the agent (tools, approvals, steps) is unchanged.
//
// The prompt travels over the child's STDIN (never argv), the CLI's output is size-capped and a timeout bounds a hung CLI.
// Any failure THROWS (the run shows it) — it never makes up an answer. A picture or PDF is written to a private temp folder and the
// CLI may only READ files from that folder (no shell, no edits, no web), so it can look at them; the folder is deleted afterwards.
// Text files are included in full.

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProviderNotConfiguredError, ProviderCallError } = require('../agent/reasoning/providers/errors');

const MODEL_SETTING = 'llm.claude_cli.model';
const PATH_SETTING = 'llm.claude_cli.path';
const CALL_TIMEOUT_MS = 150_000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;

function run(spawn, cliPath, args, stdinInput, timeoutMs, cwd) {
  return new Promise((resolve) => {
    let child;
    try {
      // shell only on Windows, where `claude` is a .cmd shim; every argv element is a fixed literal, the prompt is on stdin
      child = spawn(cliPath, args, cwd ? { shell: process.platform === 'win32', cwd } : { shell: process.platform === 'win32' });
    } catch (error) {
      resolve({ error, code: null, stdout: '' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      finish({ timedOut: true, code: null, stdout, stderr });
    }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => { if (stdout.length < MAX_STDOUT_BYTES) stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d.toString(); });
    child.on('error', (error) => finish({ error, code: null, stdout, stderr }));
    child.on('close', (code) => finish({ code, stdout, stderr }));
    try {
      if (child.stdin) { child.stdin.on('error', () => { /* the CLI may exit before reading */ }); child.stdin.write(stdinInput); child.stdin.end(); }
    } catch { /* handled by close/error */ }
  });
}

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** A picture or PDF block: saved into `files` (when we have somewhere to put it) and named in the text so the CLI can open it. */
function attachText(b, files) {
  const what = b.type === 'image' ? 'picture' : 'PDF';
  const src = b.source || {};
  const ext = EXT[String(src.media_type || '').toLowerCase()];
  if (files && src.type === 'base64' && typeof src.data === 'string' && ext && files.length < 8) {
    const name = `attachment_${files.length + 1}.${ext}`;
    files.push({ name, data: src.data });
    return `[a ${what} was attached: read the file ${name} with the Read tool and use what it shows]`;
  }
  return `[a ${what} was attached but could not be passed on]`;
}

function blockText(b, toolNames, files) {
  if (b.type === 'text') return b.text;
  if (b.type === 'image' || b.type === 'document') return attachText(b, files);
  if (b.type === 'tool_use') { toolNames[b.id] = b.name; return `(called the tool ${b.name} with ${clip(JSON.stringify(b.input || {}), 4000)})`; }
  if (b.type === 'tool_result') return `(result of ${toolNames[b.tool_use_id] || 'a tool'}: ${clip(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 20000)})`;
  return '';
}

/** The whole conversation as plain text for the CLI. */
function transcript(messages, files) {
  const toolNames = {};
  return messages.map((m) => {
    const who = m.role === 'assistant' ? 'ASSISTANT' : 'PERSON / TOOL RESULTS';
    const body = typeof m.content === 'string' ? m.content : (m.content || []).map((b) => blockText(b, toolNames, files)).filter(Boolean).join('\n');
    return `${who}:\n${body}`;
  }).join('\n\n');
}

function buildPrompt({ system, messages, tools, format }, files) {
  if (format === 'json') {
    // the caller defines the JSON itself (in its system text): no tool protocol, no wrapper
    return [system, '', 'INPUT:', transcript(messages, files), '', 'Reply with ONE JSON object exactly as described above, and nothing else (no prose, no code fence).'].join(String.fromCharCode(10));
  }
  const list = (tools || []).map((t) => `- ${t.name}: ${t.description}\n  input: ${JSON.stringify(t.input_schema)}`).join('\n');
  return [
    system,
    '',
    'TOOLS YOU CAN USE (only these):',
    list || '(none)',
    '',
    'CONVERSATION SO FAR:',
    transcript(messages, files),
    '',
    'HOW TO REPLY: answer with ONE JSON object and nothing else (no prose before or after, no code fence).',
    'To look something up or propose a change, reply {"tool_calls":[{"name":"<tool name>","input":{…}}]}. You will then be given the results and can continue.',
    'When you are finished, reply {"answer":"<what you tell the person, in short plain words>"}.',
  ].join('\n');
}

/** Pulls the JSON object out of what the CLI printed (an envelope with `result`, maybe fenced, maybe with a sentence around it). */
function parseReply(stdout) {
  let text = String(stdout || '');
  try {
    const env = JSON.parse(text);
    if (env && typeof env.result === 'string') text = env.result;
  } catch { /* not an envelope: use the text as it is */ }
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1];
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return { obj: JSON.parse(text.slice(a, b + 1)), raw: text }; } catch { /* fall through to plain text */ }
  }
  return { obj: null, raw: text.trim() };
}

function toBlocks(parsed, seq) {
  const { obj, raw } = parsed;
  if (obj && Array.isArray(obj.tool_calls) && obj.tool_calls.length) {
    return obj.tool_calls.slice(0, 5).map((c, i) => ({ type: 'tool_use', id: `cli_${seq}_${i}`, name: String(c.name || ''), input: c.input && typeof c.input === 'object' ? c.input : {} }));
  }
  const answer = obj && typeof obj.answer === 'string' ? obj.answer : raw;
  return [{ type: 'text', text: answer || 'Done.' }];
}

/** Returns an `llm({ system, messages, tools })` that has the same shape as the API call. */
function createCliLlm({ settings, spawn = childProcess.spawn } = {}) {
  let seq = 0;
  return async function llm(args) {
    const cliPath = (settings && settings.get(PATH_SETTING)) || 'claude';
    const model = settings && settings.get(MODEL_SETTING);
    const cliArgs = ['-p', '--output-format', 'json'];
    if (model) cliArgs.push('--model', String(model));
    const files = [];
    const prompt = buildPrompt(args, files);
    let dir = null;
    if (files.length) {
      // the CLI can only read this one folder, and nothing else (no shell, no edits, no web)
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-att-'));
      for (const f of files) fs.writeFileSync(path.join(dir, f.name), Buffer.from(f.data, 'base64'));
      cliArgs.push('--add-dir', dir, '--allowedTools', 'Read', '--disallowedTools', 'Bash,Edit,Write,WebFetch,WebSearch,Task,NotebookEdit');
    }
    let res;
    try { res = await run(spawn, cliPath, cliArgs, prompt, CALL_TIMEOUT_MS, dir); }
    finally { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder, the OS cleans it */ } } }
    if (res.error && (res.error.code === 'ENOENT' || /not found|not recognized/i.test(String(res.error.message)))) {
      throw new ProviderNotConfiguredError('claude_cli', 'The Claude CLI is not installed on the server yet. Install Claude Code there and sign in, or add an Anthropic API key in Settings.');
    }
    if (res.timedOut) throw new ProviderCallError('claude_cli', 'The Claude CLI took too long to answer', { retriable: true });
    if (res.error) throw new ProviderCallError('claude_cli', `The Claude CLI could not start: ${res.error.message}`, { retriable: true });
    if (res.code !== 0) {
      const notSignedIn = /log ?in|not authenticated|authentication|credential/i.test(res.stderr || '') || /log ?in|not authenticated/i.test(res.stdout || '');
      if (notSignedIn) throw new ProviderNotConfiguredError('claude_cli', 'The Claude CLI on the server is not signed in. Sign in to Claude there once, then try again.');
      throw new ProviderCallError('claude_cli', `The Claude CLI stopped with an error (code ${res.code})`, { retriable: true });
    }
    seq += 1;
    return { content: toBlocks(parseReply(res.stdout), seq), stop_reason: 'end_turn' };
  };
}

module.exports = { createCliLlm, buildPrompt, parseReply, toBlocks, transcript };
