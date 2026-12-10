'use strict';

// What an agent says back when the operator writes to it. No AI is involved yet: the reply is built from
// the real numbers (the same data behind the cards), in plain words, and it says what it did with the note.
// When an AI key is connected, a model can take over the free-form part; the thread and the actions stay the same.
//
// One real action exists today: a note to a PRODUCT agent that asks to push (or ease off) that product is
// recorded as a Goal-scoped steering instruction (agent_feedback, type priority_change). That is the same
// "nudge the agent" door the Insights agent uses, so the planner reads it when it makes the next daily plan.
// Every other note is saved and answered with the facts, and the reply says it did not change anything.

const crypto = require('node:crypto');
const chat = require('./chat');
const evalMod = require('../agentEval/eval');

const STEER_DAYS = 14;
const PUSH = /\b(push|badha|badhao|badhana|badhaao|increase|zyada|jyada|tez|boost|focus|prioriti[sz]e|lagao|lagwao)\b/i;
const EASE = /\b(reduce|lower|less|kam kar|kam kro|kam karo|ruk|stop|band|de-?prioriti[sz]e)\b/i;
const WHY = /\b(kyu|kyun|kyon|why|kaise|kam hai|itna kam|low|peeche|behind)\b/i;

// the products a shared agent can be told to push, by the words people write
const PRODUCTS = [['pmjdy', /\bpmjdy\b|jan ?dhan/i], ['pmjjby', /\bpmjjby\b/i], ['pmsby', /\bpmsby\b/i], ['apy', /\bapy\b|atal/i], ['passbook', /\bpassbook\b/i]];
const productIn = (t) => { const f = PRODUCTS.find(([, re]) => re.test(String(t || ''))); return f ? f[0] : null; };

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => isoDay(Date.parse(`${iso}T00:00:00Z`) + n * 86400000);
const daysUntil = (iso, nowMs) => (iso ? Math.max(0, Math.ceil((Date.parse(`${iso}T00:00:00Z`) - nowMs) / 86400000)) : null);
const pctOf = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

function intentOf(text) {
  const t = String(text || '');
  if (EASE.test(t) && !PUSH.test(t)) return 'ease';
  if (PUSH.test(t)) return 'push';
  if (WHY.test(t)) return 'why';
  return 'status';
}

function effLine(e, what) {
  if (!e || !e.sent) return `I have not ${what} for this CSP in the last 5 weeks.`;
  const parts = [`I ${what} ${e.sent} time${e.sent === 1 ? '' : 's'} in the last 5 weeks.`];
  if (e.matured) parts.push(`${e.acted} of the ${e.matured} that are a week old or more were followed by the number going up (${e.acted_rate}%).`);
  else parts.push('None is a week old yet, so I cannot see a result.');
  if (e.baseline_rate !== null && e.matured) parts.push(`In weeks with no message it went up ${e.baseline_rate}% of the time.`);
  return parts.join(' ');
}

function productReply(db, { me, agentKey, intent, text, actor, nowMs, eff }) {
  const ref = agentKey.slice('planner:'.length);
  const g = db
    .prepare(
      `SELECT g.id, g.progress_value AS progress, g.target_value AS target, g.current_period_end AS period_end, pa.name
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
        WHERE g.micro_entrepreneur_id = ? AND pa.external_ref = ? AND g.status = 'active' AND g.deleted_at IS NULL`
    )
    .get(me.id, ref);
  if (!g) return { text: 'I could not find this goal any more.', acted: false };
  const progress = Number(g.progress) || 0;
  const target = Number(g.target) || 0;
  const left = Math.max(0, target - progress);
  const days = daysUntil(g.period_end, nowMs);
  const focus = db
    .prepare('SELECT focus_goal_id, rationale, created_at FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(me.id);
  const isFocus = focus && focus.focus_goal_id === g.id;
  const lines = [];
  lines.push(`${g.name} for ${me.full_name}: ${progress} done out of ${target} this month (${pctOf(progress, target)}%).`);
  if (left > 0 && days) lines.push(`${left} more are needed in the ${days} day${days === 1 ? '' : 's'} left, about ${(left / days).toFixed(1)} a day.`);
  else if (left === 0) lines.push('The target is already reached.');
  lines.push(isFocus ? `The CSP Focus Agent is pushing ${g.name} right now (since ${isoDay(focus.created_at)}).` : 'The CSP Focus Agent is pushing another product right now, so this one gets fewer messages.');
  lines.push(effLine(eff, `sent messages about ${g.name}`));

  let acted = false;
  if (intent === 'push' || intent === 'ease') {
    const today = isoDay(nowMs);
    const business = me.business_id;
    // a new instruction replaces the operator's earlier one on this goal, so they do not stack
    db.prepare("UPDATE agent_feedback SET status = 'revoked', updated_at = ?, updated_by = ? WHERE goal_id = ? AND scope = 'goal' AND status = 'active' AND created_by LIKE 'operator:%'").run(nowMs, `operator:${actor || 'unknown'}`, g.id);
    db.prepare(
      `INSERT INTO agent_feedback (id, business_id, scope, goal_id, micro_entrepreneur_id, instruction, directive_type, effective_from, effective_until, status, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, 'goal', ?, NULL, ?, 'priority_change', ?, ?, 'active', ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), business, g.id, `${intent === 'ease' ? 'Reduce' : 'Push'} ${g.name} for ${me.full_name}. Operator said: ${text}`, today, addDays(today, STEER_DAYS), nowMs, `operator:${actor || 'unknown'}`, nowMs, `operator:${actor || 'unknown'}`);
    acted = true;
    lines.push(`Done: I ${intent === 'ease' ? 'lowered' : 'raised'} the priority of ${g.name} for this CSP for the next ${STEER_DAYS} days. The planner reads this when it makes the next daily plan (about 10:40 AM).`);
  } else if (intent === 'why') {
    lines.push(progress === 0 ? 'Nothing has been done on it yet this month.' : left > 0 ? 'It is behind because the work done so far is less than what the target needs each day.' : '');
    lines.push('If you want it pushed, write "push it" and I will raise its priority.');
  } else {
    lines.push('Your note is saved. To raise its priority, write "push it".');
  }
  return { text: lines.filter(Boolean).join('\n'), acted };
}

/** writing the same push twice must not stack two instructions: an active one of the same kind (and product) at this part is withdrawn, then the new one is given */
function withdrawSame(ins, db, { businessId, nodeId, kind, product, nowMs }) {
  const same = (i) => i.kind === kind && (kind !== 'focus' || String(i.product || '').toLowerCase() === String(product || '').toLowerCase());
  for (const i of ins.listAt(db, { businessId, nodeId, nowMs }).filter(same)) ins.withdraw(db, { businessId, id: i.id, nowMs });
}

const LEVEL_OF_KEY = { lho: 'circle', rbo: 'rbo', branch: 'branch', rm: 'rm' };

/**
 * What this agent has been TOLD: the instructions given at it, those passed down to it from above, the campaigns running under it,
 * and anything else held for it (directives from the bank, information fed down). Read live from the Hierarchy, so whatever is saved
 * there is what the agent says, whichever way the question is worded. `part` is the hierarchy part for a shared agent, or null for
 * an agent that belongs to one CSP (it is then told what applies to that CSP).
 */
function toldLines(db, { businessId, cspCode, part, nowMs }) {
  const instructions = require('../../org/instructions');
  const campaign = require('../../org/campaign');
  const { cspsUnder } = require('../../sourceSync/orgMap');
  const lines = [];
  const own = part ? instructions.listAt(db, { businessId, nodeId: part.id, nowMs }) : instructions.listAt(db, { businessId, cspCode, nowMs });
  const above = instructions.activeFor(db, businessId, cspCode, nowMs).filter((i) => !own.some((o) => o.id === i.id));
  const fmt = (i) => `- ${i.kind === 'hold' ? 'HOLD' : i.kind === 'focus' ? `FOCUS ${i.product || ''}`.trim() : 'INFO'}${i.until ? ` until ${i.until}` : i.kind === 'info' ? '' : ' (no end date: it keeps running until withdrawn)'}: ${i.text}${i.effect && i.effect.words ? ` [${i.effect.words}]` : ''}`;
  lines.push(own.length ? `What I have been told (${own.length}):\n${own.map(fmt).join('\n')}` : 'Nothing has been told to me directly.');
  if (above.length) lines.push(`Passed down to me from above (${above.length}):\n${above.map((i) => `${fmt(i)} (from ${i.from})`).join('\n')}`);
  const codes = part ? cspsUnder(db, businessId, part.id) : [cspCode];
  const camps = part ? campaign.forNode(db, businessId, codes, { nowMs }) : campaign.forCsp(db, businessId, cspCode, { nowMs });
  if (camps.length) {
    lines.push(`Campaigns I am running:\n${camps.map((c) => `- ${c.campaign.name} (${c.campaign.status}, ${c.campaign.dates ? `${c.campaign.dates[0]} to ${c.campaign.dates[c.campaign.dates.length - 1]}` : ''}): ${c.headline || ''}`.trim()).join('\n')}`);
  }
  if (part) {
    const held = db.prepare(`SELECT kind, source_agent, substr(payload, 1, 300) AS payload FROM context_item WHERE business_id = ? AND scope_node_id = ? AND kind <> 'instruction' AND (valid_until IS NULL OR valid_until >= ?) ORDER BY created_at DESC LIMIT 8`).all(businessId, part.id, nowMs);
    for (const h of held) {
      let txt = '';
      try { const p = JSON.parse(h.payload.length >= 300 ? '{}' : h.payload); txt = p.text || p.summary || p.note || ''; } catch { txt = ''; }
      lines.push(`Also held for me (${h.kind.replace(/_/g, ' ')}${h.source_agent ? `, from ${h.source_agent}` : ''})${txt ? `: ${txt}` : ''}`);
    }
  }
  return lines;
}

/** the part of the hierarchy a shared agent (LHO, RBO, branch, RM) stands for, as seen from one CSP; null for any other agent */
function sharedPart(db, businessId, cspRef, agentKey) {
  const m = /^(lho|rbo|branch|rm):(.*)$/.exec(agentKey);
  if (!m || !cspRef) return null;
  const above = require('../../sourceSync/orgMap').agentsAbove(db, businessId, cspRef.external_ref).filter((a) => a.level === LEVEL_OF_KEY[m[1]]);
  const key = String(m[2] || '').toLowerCase();
  return above.find((a) => String(a.name || '').toLowerCase() === key) || above[0] || null;
}

/**
 * The same as respond, but for a shared agent a language model first DECIDES what the operator's message means (push a product, hold reminders until a date, pass on information, or
 * only a question) and what should be passed down (decide.js). `runLlm` is the Claude CLI (or null: then the plain word rules of respond apply, and the reply says the model was not reached).
 */
async function respondAi(db, opts, { runLlm = null } = {}) {
  const { businessId, meId, agentKey, message, actor = null, nowMs = Date.now() } = opts;
  let decision = null; let aiNote = null; let source = 'rules'; let latency = null; let aiError = null; let node = null;
  if (actor && /^(lho|rbo|branch|rm):/.test(agentKey)) {
    const cspRef = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ? AND business_id = ?').get(meId, businessId);
    const part = sharedPart(db, businessId, cspRef, agentKey);
    if (part) {
      try {
        const told = require('../../org/instructions').listAt(db, { businessId, nodeId: part.id, nowMs }).slice(0, 5).map((i) => `${i.kind}${i.product ? ` ${i.product}` : ''}: ${String(i.text).slice(0, 80)}`);
        const csps = require('../../sourceSync/orgMap').cspsUnder(db, businessId, part.id).length;
        node = part.name;
        const t0 = Date.now();
        try {
          decision = await require('./decide').decide({ runLlm, today: isoDay(nowMs + 330 * 60000), part, csps, told, message });
        } finally { latency = Date.now() - t0; }
        if (!runLlm) { aiNote = 'The AI model is not set up here, so I used the plain word rules.'; source = 'ai_not_set_up'; }
        else if (!decision) { aiNote = 'The AI model did not give a usable decision, so I used the plain word rules.'; source = 'ai_unusable'; }
        else source = 'ai';
      } catch (e) { aiNote = `The AI model could not be reached (${String(e.message).slice(0, 80)}), so I used the plain word rules.`; source = 'ai_failed'; aiError = String(e.message).slice(0, 200); }
    }
  }
  const out = respond(db, { ...opts, decision, aiNote });
  if (out && node) {
    try {
      db.prepare('INSERT INTO agent_chat_decision (id, business_id, agent_key, node_name, message, source, action, product, until_date, reason, latency_ms, error, instruction_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), businessId, agentKey, node, String(message).slice(0, 800), source, decision ? decision.action : (out.acted ? 'focus' : null), decision ? decision.product : null, decision ? decision.until : null, decision ? decision.reply : null, latency, aiError, out.instruction_id, actor, nowMs);
    } catch { /* the log is for Telemetry; the answer is already given */ }
  }
  return out;
}

function respond(db, { businessId, meId, agentKey, message, actor = null, nowMs = Date.now(), decision = null, aiNote = null }) {
  const me = db.prepare('SELECT id, business_id, full_name FROM micro_entrepreneur WHERE id = ? AND business_id = ? AND deleted_at IS NULL').get(meId, businessId);
  if (!me) return null;
  const intent = intentOf(message);
  const cspRef = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ?').get(meId);
  const effAll = (evalMod.agentEffectForCsp(db, { businessId, meId, nowMs }) || { agents: {} }).agents;
  let out;
  if (agentKey.startsWith('planner:')) {
    out = productReply(db, { me, agentKey, intent, text: message, actor, nowMs, eff: effAll[agentKey] });
  } else if (agentKey === 'focus') {
    const f = db.prepare('SELECT focus_goal_id, rationale, created_at FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1').get(meId);
    const name = f && f.focus_goal_id ? (db.prepare('SELECT pa.name FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id WHERE g.id = ?').get(f.focus_goal_id) || {}).name : null;
    out = {
      text: [
        ...toldLines(db, { businessId, cspCode: cspRef && cspRef.external_ref, part: null, nowMs }),
        name ? `I am pushing ${name} for ${me.full_name} (since ${isoDay(f.created_at)}). ${f.rationale || ''}`.trim() : 'I have not picked a product to push for this CSP yet.',
        effLine(effAll.focus, 'chose a product to push'),
        'I did not change anything. To push a particular product, write to that product\'s agent and say "push it".',
      ].join('\n'),
      acted: false,
    };
  } else if (agentKey === 'sender') {
    const rows = db.prepare('SELECT status, export_shape, scheduled_for FROM nudge WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 5').all(meId);
    out = {
      text: [
        ...toldLines(db, { businessId, cspCode: cspRef && cspRef.external_ref, part: null, nowMs }),
        rows.length ? `My last ${rows.length} messages to ${me.full_name}: ${rows.map((r) => `${r.scheduled_for} ${String(r.status).replace(/_/g, ' ')}`).join('; ')}.` : 'I have not sent this CSP any message yet.',
        effLine(effAll.sender, 'sent messages'),
        'I did not change anything. I cannot pause or change sending from here yet.',
      ].join('\n'),
      acted: false,
    };
  } else if (agentKey === 'insights') {
    const r = db.prepare('SELECT status, created_at FROM agent_insight_run WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 1').get(meId);
    out = {
      text: [
        ...toldLines(db, { businessId, cspCode: cspRef && cspRef.external_ref, part: null, nowMs }),
        r ? `My last review of ${me.full_name} was on ${isoDay(r.created_at)} (${String(r.status).replace(/_/g, ' ')}).` : 'I have not reviewed this CSP yet.',
        effLine(effAll.insights, 'gave advice'),
        'I did not change anything.',
      ].join('\n'),
      acted: false,
    };
  } else {
    // shared agents: LHO / RBO / Branch / RM
    const part = sharedPart(db, businessId, cspRef, agentKey);
    const node = (() => {
      const m = /^(lho|rbo|branch|rm):(.+)$/.exec(agentKey);
      const last = db.prepare('SELECT MAX(as_of) AS d FROM agent_eval_node WHERE business_id = ?').get(businessId).d;
      if (!m || !last) return null;
      const key = m[1] === 'lho' || m[1] === 'rm' ? m[2] : null;
      return key ? db.prepare('SELECT * FROM agent_eval_node WHERE business_id = ? AND as_of = ? AND level = ? AND node_key = ?').get(businessId, last, m[1], key) : null;
    })();
    // "push pmjdy in the Lucknow LHO": from an operator, to a shared agent, a push for a named product is not just a note. It becomes the instruction "focus on that product",
    // held by this part of the hierarchy and passed down to every agent below it, and the goals under it are re-planned at once.
    let given = null;
    let said = null; // what the model said back, when it only answered
    if (part && actor && decision) {
      const ins = require('../../org/instructions');
      if (decision.action === 'none') said = decision.reply;
      else {
        const until = decision.action === 'hold' ? decision.until : decision.action === 'focus' ? addDays(isoDay(nowMs + 330 * 60000), STEER_DAYS * 2) : null;
        if (decision.action !== 'info') withdrawSame(ins, db, { businessId, nodeId: part.id, kind: decision.action, product: decision.product, nowMs });
        const r = ins.give(db, { businessId, nodeId: part.id, kind: decision.action, product: decision.product, text: decision.text, until, actor, nowMs });
        if (r.error) given = { error: r.error };
        else {
          given = { id: r.id, reaches: r.reaches, kind: decision.action, product: decision.product, until, name: part.name, why: decision.reply, text: decision.text };
          if (decision.action !== 'info') Promise.resolve(ins.applyNow(db, { id: r.id, businessId, nodeId: part.id, kind: decision.action, actor })).catch(() => { /* saved; it then takes effect at the next plan */ });
        }
      }
    } else if (part && actor && intent === 'push' && productIn(message)) {
      const product = productIn(message);
      const ins = require('../../org/instructions');
      withdrawSame(ins, db, { businessId, nodeId: part.id, kind: 'focus', product, nowMs });
      const r = ins.give(db, { businessId, nodeId: part.id, kind: 'focus', product, text: String(message).trim().slice(0, 500), until: addDays(isoDay(nowMs + 330 * 60000), STEER_DAYS * 2), actor, nowMs });
      if (r.error) given = { error: r.error };
      else {
        given = { id: r.id, reaches: r.reaches, kind: 'focus', product, name: part.name };
        Promise.resolve(ins.applyNow(db, { id: r.id, businessId, nodeId: part.id, kind: 'focus', actor })).catch(() => { /* saved; it then takes effect at the next plan */ });
      }
    }
    out = {
      text: [
        given && !given.error ? `Done: ${given.why ? `${given.why} ` : `I told ${given.name}${given.kind === 'hold' ? ` to hold ordinary reminders until ${given.until}` : given.kind === 'info' ? ' (information only, nothing is pushed or stopped)' : ` to push ${String(given.product).toUpperCase()}`}. `}It reaches ${given.reaches} CSP${given.reaches === 1 ? '' : 's'} and is passed down to every agent below${given.kind === 'info' ? '.' : ', and the goals under it are being re-planned now.'}${given.kind === 'focus' ? ` It runs for ${STEER_DAYS * 2} days unless withdrawn in the Hierarchy.` : ''}${given.text ? ` What was passed down: "${given.text}"` : ''}` : null,
        said ? `${said} Nothing was passed down.` : null,
        aiNote,
        given && given.error ? `I could not pass it on: ${given.error}` : null,
        ...toldLines(db, { businessId, cspCode: cspRef && cspRef.external_ref, part, nowMs }),
        node ? `${node.csps} CSPs sit under this ${agentKey.split(':')[0].toUpperCase()}. ${node.matured} of the messages sent to them are a week old or more, and after ${node.acted} of those the number went up (${pctOf(node.acted, node.matured)}%).` : '',
        (given && !given.error) || said ? null : 'Your note is saved. To make this agent act on it, name the product and say push (for example "push pmjdy"), or give it an instruction in the Hierarchy ("Tell ...") or ask the Workspace agent; the instruction is then passed down to every agent below it.',
      ].filter(Boolean).join('\n'),
      acted: Boolean(given && !given.error),
      instructionId: given && !given.error ? given.id : null,
      nodeName: part ? part.name : null,
    };
  }
  chat.addAgentMessage(db, { businessId, meId, agentKey, body: out.text, nowMs: nowMs + 1 });
  return { intent, acted: out.acted, instruction_id: out.instructionId || null, node_name: out.nodeName || null };
}

module.exports = { respond, respondAi, intentOf, STEER_DAYS };
