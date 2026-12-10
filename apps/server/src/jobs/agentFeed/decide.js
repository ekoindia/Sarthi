'use strict';

// The decision behind what an operator writes to a shared agent (LHO, RBO, branch, RM). A language model reads the message, knows which part of the hierarchy it is written to, how many
// CSPs sit under it and what it has already been told, and DECIDES what to pass down: push a product (focus), hold the ordinary reminders until a date (hold), or pass on plain
// information (info), or nothing at all (a question). What it decides is then checked by the same rules as the Hierarchy's "Tell ...": a known product, a real future date within 60 days, a
// bounded text. The model only proposes the content; the instruction is written by org/instructions.give, so it cannot do anything the Hierarchy could not.
// With no model reachable the caller falls back to the plain word rules (a push for a named product), and says so.

const PRODUCTS = ['pmjdy', 'pmjjby', 'pmsby', 'apy', 'passbook'];
const KINDS = ['focus', 'hold', 'info', 'none'];
const DAY = 86400e3;

function promptFor({ today, part, csps, told, message }) {
  return `You decide what a message from an operator means for the field agents of an SBI kiosk (CSP) programme. Today is ${today} (India).
The operator wrote to the agent of: ${part.name} (${part.level}), which has ${csps} CSPs under it. Whatever you decide is passed down to every agent below it.
What this agent has already been told: ${told.length ? told.join(' | ') : 'nothing'}.
The operator's message (it may be Hindi, Hinglish or English): """${String(message).slice(0, 800)}"""

Choose ONE:
- "focus": push one product (one of ${PRODUCTS.join(', ')}) harder. Needs "product".
- "hold": stop ordinary reminders to these CSPs until a date (rain, strike, festival, a bank order). Needs "until" (YYYY-MM-DD, after today, within 60 days).
- "info": the operator is telling the agents a fact or a way of working that they should know, but nothing should be pushed or stopped.
- "none": it is a question or chat, nothing to pass down.
Answer with ONLY this JSON, nothing else:
{"action":"focus|hold|info|none","product":"<one of the products or null>","until":"YYYY-MM-DD or null","text":"the instruction to pass down, one or two plain sentences, in the operator's words made clear","reply":"one plain sentence to the operator saying what you decided and why"}`;
}

/** keeps only a decision that passes the rules; returns null when it does not */
function clean(text, today) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let raw;
  try { raw = JSON.parse(m[0]); } catch { return null; }
  const action = String(raw.action || '').toLowerCase();
  if (!KINDS.includes(action)) return null;
  const reply = String(raw.reply || '').trim().slice(0, 300);
  if (action === 'none') return { action, reply };
  const body = String(raw.text || '').trim().slice(0, 500);
  if (body.length < 5) return null;
  const out = { action, text: body, reply, product: null, until: null };
  if (action === 'focus') {
    const p = String(raw.product || '').toLowerCase();
    if (!PRODUCTS.includes(p)) return null;
    out.product = p;
  }
  if (action === 'hold') {
    const u = String(raw.until || '');
    const t = Date.parse(`${u}T00:00:00Z`);
    const now = Date.parse(`${today}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(u) || !(t > now) || t > now + 60 * DAY) return null;
    out.until = u;
  }
  return out;
}

/** @param runLlm async (args) => { content:[{type:'text',text}] } as createCliLlm returns; null when no model is set up */
async function decide({ runLlm, today, part, csps, told = [], message }) {
  if (!runLlm) return null;
  const system = promptFor({ today, part, csps, told, message });
  const reply = await runLlm({ system, messages: [{ role: 'user', content: String(message).slice(0, 800) }], tools: [], format: 'json' });
  const text = (reply.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return clean(text, today);
}

module.exports = { decide, clean, promptFor, PRODUCTS };
