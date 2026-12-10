'use strict';

// Claude Subscription adapter (llm-provider-architecture.md §2.3). Uses the host's
// logged-in Claude Code CLI in headless print mode — NO key is stored; auth lives in the
// user's own `claude` login on the host. The CLI's print mode does not expose forced
// tool_choice, so the emit_plan schema is INSTRUCTED as "reply with only this JSON", then
// parsed and validated by the same Ring C validator + repair loop the API adapters use.
//
// Safety / Windows note: on Windows, `claude` is really a `claude.cmd` shim — spawn()
// only resolves that via shell:true (verified empirically; Node does NOT special-case
// spawning a bare `.cmd` path directly even with an explicit extension — that throws
// EINVAL). shell:true is only safe here because EVERY argv element is a short fixed
// literal (-p/--output-format/json/--model/<setting-configured name>) — NEVER the
// prompt itself, which is arbitrary real-world text (Goal titles, CSP names, Business
// data) that could contain shell metacharacters. The prompt instead goes over the
// child's STDIN, a channel a shell never parses, verified against the real CLI to
// correctly deliver quotes/`&`/`;`/backticks intact. argv-only content would risk
// exactly the injection Node's own shell:true deprecation warning describes.
//
// stdout is size-capped and a hard timeout bounds a hung CLI. Any non-zero exit /
// timeout / unparseable output THROWS — never a silent local downgrade.

const childProcess = require('node:child_process');
const { EMIT_PLAN_TOOL, systemPrompt, userMessage, repairMessage, toolInputToDraft } = require('./prompt');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');

const MODEL_SETTING = 'llm.claude_cli.model'; // optional; default = subscription default
const DEFAULT_CLI = 'claude';
const CALL_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 8_000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const CONFIGURED_TTL_MS = 30_000; // cache the version probe so Settings + configured() stay cheap

function claudeCliProvider(deps = {}) {
  const settings = deps.settings || null;
  const spawn = deps.spawn || childProcess.spawn;
  const cliPath = (settings && settings.get('llm.claude_cli.path')) || deps.cliPath || DEFAULT_CLI;

  const id = 'claude_cli';
  const label = 'Claude Subscription';

  let cache = null; // { at: number, value: boolean }

  // `stdinInput`, when given, is written to the child's stdin and the stream
  // closed — this is the ONLY channel the prompt ever travels through (see
  // the header note on why: argv would put arbitrary real-world text through
  // shell:true's unescaped concatenation).
  function run(args, { timeoutMs, stdinInput }) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cliPath, args, { shell: true });
      } catch (err) {
        resolve({ error: err, code: null, stdout: '', stderr: String(err && err.message) });
        return;
      }
      let stdout = '';
      let stderr = '';
      let done = false;
      let truncated = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        finish({ error: new Error('timeout'), timedOut: true, code: null, stdout, stderr });
      }, timeoutMs);

      if (child.stdout) {
        child.stdout.on('data', (d) => {
          if (truncated) return;
          stdout += d.toString();
          if (stdout.length > MAX_STDOUT_BYTES) {
            stdout = stdout.slice(0, MAX_STDOUT_BYTES);
            truncated = true;
          }
        });
      }
      if (child.stderr) {
        child.stderr.on('data', (d) => {
          stderr += d.toString();
        });
      }
      child.on('error', (err) => finish({ error: err, code: null, stdout, stderr }));
      child.on('close', (code) => finish({ error: null, code, stdout, stderr }));

      if (child.stdin) {
        // See llmClient.js's identical fix for the full rationale: an
        // unhandled 'error' (EPIPE) on the stdin stream itself — not the
        // child process — is an uncaught exception that crashes the whole
        // server. This call runs on every real plan, so it's the highest-
        // traffic place this could fire.
        child.stdin.on('error', () => {});
        if (stdinInput != null) child.stdin.write(stdinInput);
        child.stdin.end();
      }
    });
  }

  // Binary exists AND the CLI runs (a logged-out CLI still prints a version, but a missing
  // binary throws ENOENT). We treat a clean `--version` as "usable"; a real auth failure
  // surfaces at compose() time as a ProviderCallError, which is fail-loud, not a downgrade.
  async function configured() {
    const now = Date.now();
    if (cache && now - cache.at < CONFIGURED_TTL_MS) return cache.value;
    const res = await run(['--version'], { timeoutMs: VERSION_TIMEOUT_MS });
    const value = !res.error && res.code === 0;
    cache = { at: now, value };
    return value;
  }

  function buildPrompt(bundle, opts) {
    const schema = JSON.stringify(EMIT_PLAN_TOOL.input_schema);
    const parts = [
      systemPrompt(bundle),
      '',
      userMessage(bundle),
    ];
    if (opts.repairViolation) parts.push('', repairMessage(opts.repairViolation));
    parts.push(
      '',
      'Reply with ONLY a single JSON object matching this schema. No prose, no explanation, no code fence:',
      schema
    );
    return parts.join('\n');
  }

  async function compose(bundle, opts = {}) {
    if (!(await configured())) {
      throw new ProviderNotConfiguredError(id, 'The `claude` CLI is not installed or not logged in on this host');
    }
    const prompt = buildPrompt(bundle, opts);
    const model = settings && settings.get(MODEL_SETTING);
    // No prompt in argv — see the header note. `-p` with no positional
    // argument reads the prompt from stdin (verified against the real CLI).
    const args = ['-p', '--output-format', 'json'];
    if (model) args.push('--model', model);

    const res = await run(args, { timeoutMs: CALL_TIMEOUT_MS, stdinInput: prompt });
    if (res.timedOut) {
      throw new ProviderCallError(id, 'claude CLI timed out', { retriable: true });
    }
    if (res.error) {
      throw new ProviderCallError(id, `claude CLI failed to run: ${res.error.message}`, { retriable: true });
    }
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout || '').trim().slice(0, 500);
      throw new ProviderCallError(
        id,
        `claude CLI exited with code ${res.code}${detail ? `: ${detail}` : ''}`,
        { retriable: true }
      );
    }

    const out = parseCliOutput(res.stdout);
    if (!out) {
      throw new ProviderCallError(id, 'claude CLI returned unparseable output', { retriable: true });
    }
    return toolInputToDraft(out, bundle, { composer: id, model: model || 'claude-subscription' });
  }

  return { id, label, configured, compose };
}

// The CLI in `--output-format json` prints an envelope { ..., result: "<text>" }; the text is
// the model's reply which we instructed to be raw JSON (but may still arrive fenced). Strip
// the fence, then JSON.parse. Returns the emit_plan input object, or null if unrecoverable.
function parseCliOutput(stdout) {
  let text = stdout;
  try {
    const envelope = JSON.parse(stdout);
    if (envelope && typeof envelope.result === 'string') text = envelope.result;
    else if (envelope && typeof envelope === 'object' && 'proceed' in envelope) return envelope; // already the object
  } catch {
    // stdout wasn't the JSON envelope — fall through and try to parse it directly as the result
  }
  const stripped = stripFence(text).trim();
  try {
    const obj = JSON.parse(stripped);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function stripFence(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) return fence[1];
  return text;
}

module.exports = { claudeCliProvider, parseCliOutput, MODEL_SETTING };
