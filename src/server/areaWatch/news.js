'use strict';

// SBI news that could change what CSPs do or earn, every day. Only SBI (the bank the CSPs work for): its own staff strikes, an industry-wide bank strike that includes SBI, announced
// downtime, and also rule and commission changes for BCs and CSPs, payment rules, bank holidays, scheme drives and fraud or KYC notices, each with what it could do to activity. Once a day the Claude CLI that TARA already runs is asked to SEARCH THE WEB and to answer in a fixed shape. A language model can invent things, so nothing it says is
// kept unless (1) it names a web address as its source, (2) the kind, status and dates are in the allowed lists, and (3) the dates are close to today. Every kept item shows its
// source link on the page, so a person can read the article. A strike at some OTHER bank is not kept: it does not stop SBI CSPs.

const spawnDefault = require('node:child_process').spawn;

const KINDS = ['sbi_strike', 'sbi_outage', 'other'];

/** at most `max` characters, cut at the end of a sentence or, failing that, at a word, never in the middle of one */
function tidy(text, max) {
  const t = String(text || '').trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  if (stop > max * 0.5) return cut.slice(0, stop + 1);
  return `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}
const STATUSES = ['confirmed', 'announced', 'rumour'];
const TOPICS = ['disruption', 'policy', 'payments', 'holiday', 'scheme', 'security'];
const DIRECTIONS = ['up', 'down', 'unclear'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMEOUT_MS = 170_000;
const DAY = 86400e3;

function promptFor(states, today) {
  return `Today is ${today} (India). You are checking disruption news about State Bank of India (SBI) for a kiosk-banking programme whose agents (CSPs) work in these states: ${states.join(', ')}.
Search the web for news from the last 7 days and announcements for the next 14 days about ONLY these things, all about SBI or rules SBI must follow:
1. topic "disruption": a strike or work boycott by SBI staff or SBI unions, or an industry-wide bank strike (UFBU, AIBEA, BEFI, AIBOC, NOBW) that includes SBI; announced SBI downtime or an outage of SBI services (net banking, YONO, UPI, core banking, CSP or kiosk systems). Ignore strikes at other single banks.
2. topic "policy": a change in SBI rules, circulars, commission or incentive for business correspondents (BCs), CSPs or kiosks.
3. topic "payments": a change in rules or limits for AEPS, UPI, IMPS, DBT or cash withdrawal that applies to SBI or to kiosks (RBI or NPCI).
4. topic "holiday": a bank holiday or closure that is not a Sunday (festival, election, local holiday) in the states above.
5. topic "scheme": an announcement, drive or deadline for PMJJBY, PMSBY, APY, PMJDY or another government scheme sold through SBI.
6. topic "security": a fraud, KYC or security notice from SBI that CSPs or customers must act on.
Answer with ONLY this JSON, nothing else:
{"items":[{"area":"<one of the states above, or All India>","kind":"sbi_strike|sbi_outage|other","topic":"disruption|policy|payments|holiday|scheme|security","status":"confirmed|announced|rumour","starts_on":"YYYY-MM-DD","ends_on":"YYYY-MM-DD or null","summary":"one plain sentence that says whether SBI is affected","source_url":"https://..."}]}
Use kind sbi_strike or sbi_outage only for a strike or an outage; use other for the rest. For every item also give "effect" (one plain sentence on what it could do to the activity or earnings of kiosk CSPs) and "direction" (up, down or unclear: which way it is likely to push activity).
Rules: include an item only if you found a specific article or circular for it and give its web address. Do not guess. If there is nothing, answer {"items":[]}.`;
}

/** keep only the items that pass every check; returns { items, dropped, parsed } */
function clean(text, states, today) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return { items: [], dropped: 0, parsed: false };
  let raw;
  try { raw = JSON.parse(m[0]); } catch { return { items: [], dropped: 0, parsed: false }; }
  const t = Date.parse(`${today}T00:00:00Z`);
  const areas = new Set([...states, 'All India']);
  const items = []; let dropped = 0;
  for (const it of Array.isArray(raw.items) ? raw.items : []) {
    const topic = it && it.topic ? it.topic : 'disruption';
    const direction = it && it.direction ? it.direction : 'unclear';
    const effect = it && it.effect ? String(it.effect).trim() : '';
    const ok = it && KINDS.includes(it.kind) && TOPICS.includes(topic) && DIRECTIONS.includes(direction) && (topic === 'disruption' || effect.length >= 10) && STATUSES.includes(it.status) && areas.has(it.area) && DATE.test(String(it.starts_on || '')) && /^https?:\/\/\S+$/.test(String(it.source_url || '')) && String(it.summary || '').trim().length >= 10
      && (it.ends_on === null || it.ends_on === undefined || DATE.test(String(it.ends_on)));
    const s = ok ? Date.parse(`${it.starts_on}T00:00:00Z`) : NaN;
    const back = topic === 'disruption' ? 3 : 14;
    if (!ok || !(s >= t - back * DAY && s <= t + 30 * DAY) || (it.ends_on && it.ends_on < it.starts_on)) { dropped += 1; continue; }
    items.push({ area: it.area, kind: it.kind, status: it.status, starts_on: it.starts_on, ends_on: it.ends_on || null, topic, direction, effect: effect ? tidy(effect, 420) : null, summary: tidy(it.summary, 420), source_url: String(it.source_url).slice(0, 500) });
  }
  return { items, dropped, parsed: true };
}

/** the Claude CLI with web search allowed, as one function: prompt in, text out */
function createRunner({ settings, spawn = spawnDefault } = {}) {
  return function runClaude(prompt) {
    return new Promise((resolve, reject) => {
      const cliPath = (settings && settings.get('llm.claude_cli.path')) || 'claude';
      const model = settings && settings.get('llm.claude_cli.model');
      const args = ['-p', '--output-format', 'json', '--allowedTools', 'WebSearch'];
      if (model) args.push('--model', String(model));
      let child; let out = ''; let finished = false; let timer = null;
      const done = (fn, v) => { if (!finished) { finished = true; clearTimeout(timer); fn(v); } };
      timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } done(reject, new Error('the Claude CLI took too long')); }, TIMEOUT_MS);
      try { child = spawn(cliPath, args, { shell: process.platform === 'win32' }); } catch (e) { done(reject, e); return; }
      child.on('error', (e) => done(reject, e));
      child.stdout.on('data', (c) => { if (out.length < 2e6) out += c; });
      child.on('close', (code) => {
        if (code !== 0) { done(reject, new Error(`the Claude CLI stopped with code ${code}`)); return; }
        try { const j = JSON.parse(out); if (j.is_error) done(reject, new Error('the Claude CLI reported an error')); else done(resolve, String(j.result || '')); } catch { done(resolve, out); }
      });
      if (child.stdin) { child.stdin.on('error', () => { /* it may exit before reading */ }); child.stdin.write(prompt); child.stdin.end(); }
    });
  };
}

async function checkNews({ states, today, runClaude }) {
  const text = await runClaude(promptFor(states, today));
  return clean(text, states, today);
}

module.exports = { checkNews, createRunner, clean, promptFor, KINDS, STATUSES, TOPICS };
