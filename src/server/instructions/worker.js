'use strict';

// TARA's own work on an instruction, once its AI writer is switched on. For each instruction still waiting, the AI is given the instruction, what the
// chosen agent does, and today's numbers, and writes a plan: what it understood, the steps, what would change, and any question. The plan is stored
// on the instruction (ai_draft) for an admin to read. Nothing is changed by the plan itself; the admin accepts and makes the change.
// While the AI is off (no claude_cli setting), instructions simply wait as 'waiting_for_ai' and the screen says so.

const { AGENTS } = require('.');

const EVERY_MS = 15 * 60_000;
const PER_RUN = 3;
const RETRY_FAILED_AFTER_MS = 6 * 3600e3;
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };

const SYSTEM = `You are TARA, the agent platform that helps an SBI Kiosk business (CSPs, small banking points in India) reach Rs 1 crore commission a month.
A leader has written an instruction for one of your agents. Work out how you would carry it out with the agents you have. Do not invent numbers: use only the facts given.
Reply with ONE JSON object and nothing else:
{"understood":"one sentence: what they want","steps":["2 to 5 short steps your agents would take"],"changes":["what would change in a plan, list or message, if approved"],"question":null or "one question if the instruction is unclear"}`;

function llmFor(db) {
  try {
    const settings = require('../settings');
    const get = (k) => settings.appSettings.get(db, k);
    if (get('instructions.llm') !== 'claude_cli' && get('insights.llm') !== 'claude_cli') return null;
    return require('../workspace/cliLlm').createCliLlm({ settings: { get } });
  } catch { return null; }
}

function facts(db, businessId, nowMs) {
  const b = safe(() => require('../today/briefing').build(db, businessId, nowMs), null);
  return b ? { did: b.did.slice(0, 6), stuck: b.stuck.slice(0, 5), growth: b.growth.slice(0, 5) } : {};
}

function draftText(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const lines = [];
  if (obj.understood) lines.push(`Understood: ${String(obj.understood).slice(0, 300)}`);
  if (Array.isArray(obj.steps) && obj.steps.length) lines.push(`Steps: ${obj.steps.slice(0, 5).map((s, i) => `${i + 1}. ${String(s).slice(0, 200)}`).join(' ')}`);
  if (Array.isArray(obj.changes) && obj.changes.length) lines.push(`Would change: ${obj.changes.slice(0, 5).map((s) => String(s).slice(0, 200)).join('; ')}`);
  if (obj.question) lines.push(`Question: ${String(obj.question).slice(0, 300)}`);
  return lines.length ? lines.join('\n') : null;
}

async function runOnce(db, { nowMs = Date.now(), llm = llmFor(db) } = {}) {
  if (!llm) return { ran: 0, reason: 'ai_off' };
  const rows = db.prepare("SELECT id, business_id, agent, text FROM agent_instruction WHERE status IN ('new', 'accepted') AND (ai_status = 'waiting_for_ai' OR (ai_status = 'failed' AND ai_at < ?)) ORDER BY created_at LIMIT ?").all(nowMs - RETRY_FAILED_AFTER_MS, PER_RUN);
  let ran = 0;
  for (const r of rows) {
    const agentName = (AGENTS.find((a) => a.key === r.agent) || { name: r.agent }).name;
    const user = JSON.stringify({ instruction: r.text, agent: agentName, facts: facts(db, r.business_id, nowMs) });
    let text = null;
    try {
      const reply = await llm({ system: SYSTEM, messages: [{ role: 'user', content: user }], max_tokens: 800 });
      const raw = (reply && reply.content || []).map((c) => c.text || '').join('');
      const a = raw.indexOf('{');
      const z = raw.lastIndexOf('}');
      text = a >= 0 && z > a ? draftText(safe(() => JSON.parse(raw.slice(a, z + 1)), null)) : null;
    } catch { text = null; }
    db.prepare('UPDATE agent_instruction SET ai_status = ?, ai_draft = ?, ai_at = ? WHERE id = ?').run(text ? 'drafted' : 'failed', text, nowMs, r.id);
    ran += 1;
  }
  return { ran };
}

function createScheduler({ db }) {
  let timer = null;
  let busy = false;
  const tick = () => { if (busy) return; busy = true; runOnce(db).catch(() => undefined).finally(() => { busy = false; }); };
  return {
    start() { if (timer) return; timer = setInterval(tick, EVERY_MS); if (timer.unref) timer.unref(); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick,
  };
}

module.exports = { runOnce, draftText, createScheduler, llmFor };
