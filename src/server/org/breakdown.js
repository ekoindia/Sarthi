'use strict';

// An instruction given to one agent is BROKEN DOWN for every agent below it: each one is told its own part, in its own numbers, not
// a copy of the same sentence. Two layers:
//   1. figures (always, no AI): "APY 1, PMJJBY 2, PMSBY 3 a day for every CSP" becomes, for an RBO of 40 CSPs, "APY 40, PMJJBY 80,
//      PMSBY 120 a day", and for one CSP "APY 1, PMJJBY 2, PMSBY 3". Each level also gets what that kind of agent does about it.
//   2. AI (when the Claude CLI is connected): ONE call per instruction writes how each level should act on it; it is saved on the
//      instruction (payload.breakdown) and replaces the generic duty line. If the AI is not reachable, layer 1 still stands.

const SCHEMES = ['APY', 'PMJJBY', 'PMSBY', 'PMJDY'];
const LEVELS = ['circle', 'rbo', 'branch', 'ao', 'rm', 'dc', 'csp', 'product'];
const LEVEL_WORDS = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State', csp: 'CSP', product: 'Product agent' };
const json = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

// what each kind of agent does with an instruction when nothing more specific is known
const DUTY = {
  circle: 'Keep it as the standing order for the whole circle and pass each part to the RBOs.',
  rbo: 'Split it across your branches, and follow up the branches that fall behind.',
  branch: 'Make sure every CSP of this branch acts on it, and follow up the ones that are behind.',
  ao: 'Take it to the branches in your area and help the CSPs that are behind.',
  rm: 'Put it on your daily call list: call the CSPs under you about it, behind ones first.',
  dc: 'Reach the CSPs in your field area about it and help them with the work on the spot.',
  district: 'Share it with the branches in this district.',
  state: 'Share it with the circles and branches in this state.',
  csp: 'This is what your CSP is asked to do; the daily message and call say it in Hinglish.',
  product: 'Plan this product around it.',
};

/** Numbers in the text: a scheme name followed closely by a count, e.g. "APY 1", "PMJJBY - 2 per day". */
function figures(text) {
  const out = [];
  const re = new RegExp(`\\b(${SCHEMES.join('|')})\\b[^\\d\\n]{0,14}?(\\d{1,3})\\b`, 'gi');
  let m;
  while ((m = re.exec(String(text || '')))) if (!out.some((o) => o.product === m[1].toUpperCase())) out.push({ product: m[1].toUpperCase(), per: Number(m[2]) });
  return out;
}

const daily = (text) => /\b(per day|a day|daily|roz|har din|each day|every day)\b/i.test(String(text || '')) || /\b(har|every|each)\s+CSP\b/i.test(String(text || ''));

/** The words an agent at `level` is given: where it came from, its own numbers, and its part. */
function noteFor({ level, name, parentLevel, parentName, csps, text, kind, product, until, breakdown, onlyProduct = null }) {
  const bits = [];
  bits.push(parentName ? `From the ${LEVEL_WORDS[parentLevel] || parentLevel} agent (${parentName}).` : 'Given here.');
  let nums = figures(text);
  if (onlyProduct) nums = nums.filter((n) => n.product === String(onlyProduct).toUpperCase());
  const n = Math.max(1, Number(csps) || 1);
  if (nums.length) {
    const per = daily(text) ? ' a day' : '';
    if (level === 'csp' || level === 'product') bits.push(`Your target${per}: ${nums.map((f) => `${f.product} ${f.per}`).join(', ')}.`);
    else bits.push(`For your ${n} CSP${n === 1 ? '' : 's'}${per}: ${nums.map((f) => `${f.product} ${f.per * n}`).join(', ')} (${nums.map((f) => `${f.per} each`).join(', ')}).`);
  }
  if (kind === 'hold') bits.push(`Hold ordinary messages${until ? ` until ${until}` : ''}.`);
  if (kind === 'focus' && product) bits.push(`Focus on ${product}${until ? ` until ${until}` : ''}.`);
  const ai = breakdown && (breakdown[level] || (level === 'dc' && breakdown.rm));
  bits.push(ai ? String(ai).slice(0, 400) : (DUTY[level] || DUTY.rbo));
  return bits.join(' ');
}

const PROMPT = `You break one instruction from the bank's operations team into the part each agent below should do. The hierarchy is: LHO (circle) -> RBO -> Branch -> AO -> RM / DC (field team) -> each CSP (a small village banking agent) -> one agent per product (APY, PMJJBY, PMSBY...).
Reply with ONE JSON object and nothing else, with these keys: circle, rbo, branch, ao, rm, dc, csp, product. Each value is ONE or TWO short plain sentences saying what that agent specifically does about THIS instruction (for example the RM calls the CSPs behind on APY first; the CSP is told to do 1 APY today; the product agent plans PMJJBY around 2 a day). Do not repeat the instruction word for word. Do not invent numbers that are not in the instruction. The CSP and product values may be written in simple Hinglish (Roman Hindi).`;

function buildLlm(db) {
  try {
    const settings = require('../settings');
    const get = (k) => settings.appSettings.get(db, k);
    if ((get('workspace.llm') || get('llm.provider')) !== 'claude_cli') return null;
    return require('../workspace/cliLlm').createCliLlm({ settings: { get } });
  } catch { return null; }
}

/** One AI call: how each level should act. Returns { circle, rbo, ... } or null (AI not connected, or it failed: the figures still apply). */
async function aiLevels(db, { text, kind, product, until, llm = buildLlm(db) }) {
  if (!llm) return null;
  try {
    const ask = `Instruction (kind: ${kind}${product ? `, product: ${product}` : ''}${until ? `, until ${until}` : ''}):\n${text}`;
    const out = await llm({ system: PROMPT, messages: [{ role: 'user', content: ask }], tools: [] });
    const txt = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const a = txt.indexOf('{');
    const b = txt.lastIndexOf('}');
    const obj = a >= 0 && b > a ? JSON.parse(txt.slice(a, b + 1)) : null;
    if (!obj || typeof obj !== 'object') return null;
    const clean = {};
    for (const k of LEVELS) if (typeof obj[k] === 'string' && obj[k].trim()) clean[k] = obj[k].trim().slice(0, 400);
    return Object.keys(clean).length ? clean : null;
  } catch { return null; }
}

/**
 * Break the saved instruction down (AI when connected), save it on the instruction, and rewrite what every agent below it was told.
 * Returns { ai: boolean, levels: {...}|null, figures: [...] }. Never throws.
 */
async function run(db, { instructionId, businessId, nodeId = null, llm }) {
  try {
    const row = db.prepare('SELECT payload FROM context_item WHERE id = ? AND business_id = ?').get(instructionId, businessId);
    const p = json(row && row.payload, {}) || {};
    if (!p.text) return { ai: false, levels: null, figures: [] };
    const levels = await aiLevels(db, { text: p.text, kind: p.directive || 'info', product: p.product, until: p.until, llm });
    if (levels) db.prepare('UPDATE context_item SET payload = ? WHERE id = ?').run(JSON.stringify({ ...p, breakdown: levels }), instructionId);
    if (nodeId) require('./instructions').passDown(db, { businessId, contextId: instructionId, nodeId, nowMs: Date.now() });
    require('./productAgents').passDown(db, { businessId, cspCodes: null, nowMs: Date.now() });
    return { ai: Boolean(levels), levels, figures: figures(p.text) };
  } catch { return { ai: false, levels: null, figures: [] }; }
}

module.exports = { figures, noteFor, aiLevels, run, DUTY, LEVELS };
