'use strict';

const consentStore = require('../consent/store');

// What the Workspace agent is allowed to do — and the walls around it.
//
// BOUNDED CONTEXT: a conversation belongs to exactly ONE business (or to "a business that does not exist yet", which can
// only propose creating one). Every tool is pinned to that business by the server, not by the model:
//   - data lookups run on a private in-memory copy that holds ONLY that business's rows, so another business's data (or
//     logins, keys, other conversations) does not exist for the query — there is nothing to leak;
//   - overview / change tools refuse any other business id;
//   - changes are only ever proposals that a person approves; the agent cannot change a business itself.
// Per-run limits (tool calls, proposals, size) are enforced here too.

const { DatabaseSync } = require('node:sqlite');
const businessesRepo = require('../entities/businesses/repository');
const store = require('./store');
const loginDayStore = require('../loginDay/store');
const loginDay = require('../loginDay');
const capabilities = require('./capabilities');
const webTools = require('./webTools');

const MAX_ROWS = 50;
const MAX_CELL = 240;
const MAX_COPY_ROWS = 400000; // per table copied into the private copy
const MAX_PROPOSALS_PER_RUN = 3;

// Never exposed in any conversation: logins, keys, tokens, settings and the Workspace's own tables.
const HIDDEN_TABLE = /^(user|user_new|user_audit_log|app_setting|data_source_credential|voice_call_token|workspace_\w+|orders|outbox|business_channel_setting)$|secret|password|token|credential/i;

const sqlId = (s) => `"${String(s).replace(/"/g, '""')}"`;
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

// Tables a business-bound conversation may read, with the rule that keeps only this business's rows.
function scopedTables(db, businessId) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name").all().map((r) => r.name);
  const out = [];
  for (const name of names) {
    if (HIDDEN_TABLE.test(name)) continue;
    const cols = db.prepare(`PRAGMA table_info(${sqlId(name)})`).all();
    const has = (c) => cols.some((x) => x.name === c);
    let where = null;
    if (name === 'business') where = `id = ${sqlStr(businessId)}`;
    else if (name === 'csp_branch') where = `external_ref IN (SELECT external_ref FROM micro_entrepreneur WHERE business_id = ${sqlStr(businessId)})`;
    else if (has('business_id')) where = `business_id = ${sqlStr(businessId)}`;
    if (where) out.push({ name, where, cols });
  }
  return out;
}

function clip(v) {
  if (typeof v === 'string' && v.length > MAX_CELL) return `${v.slice(0, MAX_CELL)}…`;
  return v;
}

// Runs ONE read-only SELECT against a private copy that contains only `businessId`'s rows (only the tables the query names
// are copied). Returns { rows, total_rows, truncated }.
function runScopedSql(db, businessId, rawSql) {
  const sql = String(rawSql || '').trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(sql)) throw new Error('Only a single SELECT is allowed.');
  if (sql.includes(';')) throw new Error('Only one statement at a time.');
  if (/\b(attach|detach|pragma|load_extension|sqlite_master|sqlite_schema|sqlite_temp\w*)\b/i.test(sql)) throw new Error('That is not allowed here.');
  const scope = scopedTables(db, businessId);
  const wanted = scope.filter((t) => new RegExp(`\\b${t.name}\\b`, 'i').test(sql));
  const sandbox = new DatabaseSync(':memory:');
  try {
    for (const t of wanted) {
      const colDefs = t.cols.map((c) => `${sqlId(c.name)} ${c.type || ''}`.trim()).join(', ');
      sandbox.exec(`CREATE TABLE ${sqlId(t.name)} (${colDefs})`);
      const rows = db.prepare(`SELECT * FROM ${sqlId(t.name)} WHERE ${t.where} LIMIT ${MAX_COPY_ROWS + 1}`).all();
      if (rows.length > MAX_COPY_ROWS) throw new Error(`${t.name} is too large to search whole — ask about a narrower thing.`);
      if (rows.length === 0) continue;
      const names = t.cols.map((c) => c.name);
      const ins = sandbox.prepare(`INSERT INTO ${sqlId(t.name)} (${names.map(sqlId).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`);
      sandbox.exec('BEGIN');
      for (const r of rows) ins.run(...names.map((n) => r[n] ?? null));
      sandbox.exec('COMMIT');
    }
    sandbox.exec('PRAGMA query_only = 1');
    let rows;
    try {
      rows = sandbox.prepare(sql).all();
    } catch (e) {
      const m = /no such table: (\S+)/.exec(e.message);
      throw new Error(m ? `${m[1]} is not available in this conversation (it is outside this business).` : e.message);
    }
    return {
      rows: rows.slice(0, MAX_ROWS).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clip(v)]))),
      total_rows: rows.length,
      truncated: rows.length > MAX_ROWS,
    };
  } finally {
    sandbox.close();
  }
}

// access: 'view' | 'ask' | 'suggest' | 'full' — the agent may only PROPOSE changes for someone with 'suggest' or 'full'.
const canProposeAt = (access) => access === 'suggest' || access === 'full';

function toolDefs(actor, session, access = 'full') {
  const bound = Boolean(session && session.business_id);
  const create = {
    name: 'create_artifact',
    description: 'Save a document or small page the person can open later (a report, a plan, a summary). Use kind "markdown" for text or "html" for a visual page.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' }, kind: { type: 'string', enum: ['markdown', 'html'] }, content: { type: 'string' } },
      required: ['title', 'kind', 'content'],
      additionalProperties: false,
    },
  };
  if (!bound) {
    // A conversation about a business that does not exist yet: it can only help set one up.
    return actor.role === 'operator'
      ? [
          {
            name: 'propose_create_business',
            description: 'Ask the person to approve creating a NEW business. Nothing is created until they approve.',
            input_schema: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                external_ref: { type: 'string', description: '3-32 letters/digits/dash/underscore, unique' },
                contact_email: { type: 'string' },
                notes: { type: 'string' },
              },
              required: ['name', 'external_ref'],
              additionalProperties: false,
            },
          },
          create,
          ...webTools.defs(),
        ]
      : [create, ...webTools.defs()];
  }
  const all = [
    {
      name: 'business_overview',
      description: 'Basic facts about THIS business: its details plus counts of people (CSPs), goals and messages.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'describe_tables',
      description: 'List the data tables available for this business, or the columns of one table (pass table).',
      input_schema: { type: 'object', properties: { table: { type: 'string' } }, additionalProperties: false },
    },
    {
      name: 'run_sql',
      description: `Run ONE read-only SQL SELECT to answer a question with real numbers about THIS business only (other businesses' data does not exist here). At most ${MAX_ROWS} rows come back. Money is in rupees, dates in epoch milliseconds unless the column says otherwise.`,
      input_schema: { type: 'object', properties: { sql: { type: 'string' }, why: { type: 'string' } }, required: ['sql'], additionalProperties: false },
    },
    create,
    {
      name: 'propose_update_business',
      description: 'Ask the person to approve a change to THIS business. Nothing changes until they approve. Allowed fields: name, status (active/suspended/archived), contact_email, notes, nudge_frequency_cap.',
      input_schema: {
        type: 'object',
        properties: { changes: { type: 'object', description: 'field -> new value' }, reason: { type: 'string', description: 'one plain sentence on why' } },
        required: ['changes'],
        additionalProperties: false,
      },
    },
  ];
  all.push({
    name: 'propose_do_not_contact',
    description: 'The person says someone must not be contacted (or may be contacted again). Ask them to approve adding that phone number or email to the do-not-contact list (or removing it). Every WhatsApp, email and call TARA prepares skips anyone on the list. Nothing changes until they approve.',
    input_schema: {
      type: 'object',
      properties: {
        contact: { type: 'string', description: 'a 10-digit mobile number or an email address' },
        channel: { type: 'string', enum: ['all', 'whatsapp', 'email', 'call', 'sms'], description: 'default all' },
        status: { type: 'string', enum: ['opted_out', 'opted_in'], description: 'opted_out = do not contact (default); opted_in = may be contacted again' },
        reason: { type: 'string', description: 'one short plain sentence, for example: asked on the call not to be contacted' },
      },
      required: ['contact'],
      additionalProperties: false,
    },
  });
  all.push({
    name: 'propose_rule_schedule',
    description: 'Put one of THIS business\'s automation rules on a daily time (or take it off the clock). The person says when it should run, for example "CSP self-nudge rule roz 11 baje chalao". Use the rule\'s exact name as shown on the Schedule page (without the words "Your rule:"). Times are India time. Nothing changes until they approve.',
    input_schema: {
      type: 'object',
      properties: {
        rule_name: { type: 'string', description: 'the rule\'s exact name' },
        time_ist: { type: 'string', description: 'HH:MM in India time, 24-hour, for example 11:00. Leave out to take the rule off the clock.' },
        enabled: { type: 'boolean', description: 'false to switch the rule off; default true' },
      },
      required: ['rule_name'],
      additionalProperties: false,
    },
  });
  // Login Day calls (operators only): "Patna circle's login day is 20 Oct" -> see the circles, count who can be phoned, propose the calls.
  if (actor.role === 'operator') {
    all.push(
      {
        name: 'login_day_circles',
        description: 'List the circles (the Calling Sheet\'s Circle / LHO) of THIS business with how many CSPs each has and how many of them can be phoned.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'login_day_preview',
        description: 'Count who would be phoned for one circle\'s login day (CSPs with a usable mobile) and who would not, with reasons.',
        input_schema: { type: 'object', properties: { circle: { type: 'string' } }, required: ['circle'], additionalProperties: false },
      },
      {
        name: 'propose_login_day_calls',
        description: 'The operator has said a circle has a login day. Prepare the call list and ask them to approve starting the AI phone calls NOW. Real calls only start after they approve, and begin within about 5 minutes (only between 9 am and 7 pm). Use login_day_circles / login_day_preview first so the count shown is real.',
        input_schema: {
          type: 'object',
          properties: {
            circle: { type: 'string', description: 'exactly as listed by login_day_circles, e.g. Patna' },
            login_date: { type: 'string', description: 'the circle\'s login day, YYYY-MM-DD (today or later)' },
            scheme_text: { type: 'string', description: 'schemes the call talks about; default "PMJJBY aur PMSBY"' },
          },
          required: ['circle', 'login_date'],
          additionalProperties: false,
        },
      },
    );
  }
  all.push(...webTools.defs());
  all.push(...capabilities.defs(actor)); // everything the screens show, as lookups, and the screens' actions, as proposals
  // someone below 'suggest' can read and ask, but the agent never proposes a change for them (a change always needs a person with a login to approve it)
  return canProposeAt(access) ? all : all.filter((t) => !t.name.startsWith('propose_'));
}

function count(db, sql, ...args) {
  try {
    return db.prepare(sql).get(...args).n;
  } catch {
    return null;
  }
}

function pinnedBusiness(ctx) {
  const id = ctx.session.business_id;
  const b = id ? businessesRepo.findById(ctx.db, id) : null;
  if (!b) throw new Error('This conversation is not about a business yet.');
  return b;
}

// Returns { result, step: { kind, title, detail } } — `result` goes back to the model, `step` is shown on screen.
function execute(ctx, name, input) {
  const { db, sessionId, runId, session } = ctx;
  if ((name === 'propose_update_business' || name === 'propose_create_business' || name === 'propose_login_day_calls' || name === 'propose_do_not_contact' || name === 'propose_rule_schedule') && !canProposeAt(ctx.access || 'full')) {
    throw new Error('This person can read and ask, but the agent cannot propose changes for them.');
  }
  const needsBusiness = ['business_overview', 'describe_tables', 'run_sql', 'propose_update_business', 'propose_do_not_contact', 'propose_rule_schedule', 'login_day_circles', 'login_day_preview', 'propose_login_day_calls'];
  if (capabilities.has(name)) {
    if (name.startsWith('propose_') && !canProposeAt(ctx.access)) throw new Error('This person can read and ask, but the agent cannot propose changes for them.');
    if (name.startsWith('propose_') && name !== 'propose_instruction' && ctx.actor.role !== 'operator') throw new Error('Only an operator can start or cancel a campaign, or approve a repair.');
    if (name === 'propose_instruction' && ctx.actor.role !== 'operator' && ctx.actor.role !== 'business_admin') throw new Error('Only an operator or a business admin can tell an agent something.');
    const b = pinnedBusiness(ctx);
    if (input.business_id && input.business_id !== b.id) throw new Error(`This conversation is only about ${b.name}. Open that business to ask about it.`);
    return capabilities.execute(ctx, name, input, { business: b, maxProposals: MAX_PROPOSALS_PER_RUN, addProposal: ({ action, args, summary }) => store.addProposal(db, { sessionId, runId, action, args, summary }) });
  }
  if (name.startsWith('login_day') || name === 'propose_login_day_calls') {
    if (ctx.actor.role !== 'operator') throw new Error('Only an operator can start Login Day calls.');
  }
  if (needsBusiness.includes(name)) {
    const b = pinnedBusiness(ctx);
    if (input.business_id && input.business_id !== b.id) throw new Error(`This conversation is only about ${b.name}. Open that business to ask about it.`);
  }
  if (name === 'read_web_page') {
    return webTools.readPage(input.url, ctx.web || {}).then((r) => ({ result: r, step: { kind: 'lookup', title: `Read the page ${r.title ? `“${r.title}”` : r.url}`, detail: `${r.url}
${r.text.length} characters${r.truncated ? ' (the start of a longer page)' : ''}` } }));
  }
  if (name === 'search_web') {
    return webTools.search(input.query, ctx.runClaude).then((r) => ({ result: r, step: { kind: 'lookup', title: `Searched the web: ${r.query}`, detail: r.answer.slice(0, 600) } }));
  }
  switch (name) {
    case 'business_overview': {
      const b = pinnedBusiness(ctx);
      const result = {
        business: b,
        csp_count: count(db, 'SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ?', b.id),
        active_goals: count(db, "SELECT COUNT(*) AS n FROM goal WHERE business_id = ? AND status = 'active'", b.id),
        messages_planned_or_sent: count(db, 'SELECT COUNT(*) AS n FROM nudge WHERE business_id = ?', b.id),
      };
      return { result, step: { kind: 'lookup', title: `Opened the overview of ${b.name}`, detail: `${result.csp_count ?? '?'} CSPs, ${result.active_goals ?? '?'} active goals` } };
    }
    case 'describe_tables': {
      const b = pinnedBusiness(ctx);
      const scope = scopedTables(db, b.id);
      if (input.table) {
        const t = scope.find((x) => x.name === String(input.table));
        if (!t) throw new Error(`${input.table} is not available in this conversation.`);
        const cols = t.cols.map((c) => `${c.name} ${c.type}`);
        return { result: cols, step: { kind: 'lookup', title: `Looked at the columns of ${t.name}`, detail: `${cols.length} columns` } };
      }
      const tables = scope.map((t) => t.name);
      return { result: tables, step: { kind: 'lookup', title: 'Looked at what data is available', detail: `${tables.length} tables` } };
    }
    case 'run_sql': {
      const b = pinnedBusiness(ctx);
      const r = runScopedSql(db, b.id, input.sql);
      return { result: r, step: { kind: 'lookup', title: input.why ? `Checked: ${input.why}` : `Checked ${b.name}'s data`, detail: `${input.sql}\n→ ${r.total_rows} row(s)` } };
    }
    case 'create_artifact': {
      const title = String(input.title || '').trim().slice(0, 120);
      if (!title || !input.content) throw new Error('An artifact needs a title and content.');
      const id = store.addArtifact(db, { sessionId, businessId: session.business_id, title, kind: input.kind === 'html' ? 'html' : 'markdown', content: String(input.content).slice(0, 400000), userId: ctx.actor.userId });
      return { result: { artifact_id: id, saved: true }, step: { kind: 'artifact', title: `Made “${title}”`, detail: input.kind } };
    }
    case 'propose_update_business': {
      const b = pinnedBusiness(ctx);
      const changes = input.changes && typeof input.changes === 'object' ? input.changes : {};
      if (Object.keys(changes).length === 0) throw new Error('No changes given.');
      if (count(db, 'SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?', runId) >= MAX_PROPOSALS_PER_RUN) throw new Error(`At most ${MAX_PROPOSALS_PER_RUN} changes can be proposed at a time.`);
      const lines = Object.entries(changes).map(([k, v]) => `${k}: ${b[k] ?? '—'} → ${v}`);
      const summary = `Change ${b.name}: ${lines.join('; ')}${input.reason ? ` (${input.reason})` : ''}`;
      const id = store.addProposal(db, { sessionId, runId, action: 'update_business', args: { business_id: b.id, changes }, summary });
      return { result: { proposal_id: id, status: 'waiting for the person to approve' }, step: { kind: 'proposal', title: `Asked you to approve a change to ${b.name}`, detail: lines.join('\n') } };
    }
    case 'login_day_circles': {
      const b = pinnedBusiness(ctx);
      const list = loginDayStore.listCircles(db, b.id);
      return { result: list, step: { kind: 'lookup', title: `Looked at the circles of ${b.name}`, detail: list.map((c) => `${c.circle}: ${c.callable} of ${c.csps} can be phoned`).join('\n') } };
    }
    case 'login_day_preview': {
      const b = pinnedBusiness(ctx);
      const circle = String(input.circle || '').trim();
      const { contacts, skipped, total } = loginDayStore.contactsFor(db, b.id, circle);
      if (!total) throw new Error(`There is no circle called “${circle}”.`);
      return { result: { circle, total, callable: contacts.length, not_callable: skipped.length, reasons: [...new Set(skipped.map((x) => x.reason))] }, step: { kind: 'lookup', title: `Counted who can be phoned in ${circle}`, detail: `${contacts.length} of ${total} have a usable phone number` } };
    }
    case 'propose_login_day_calls': {
      const b = pinnedBusiness(ctx);
      if (count(db, 'SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?', runId) >= MAX_PROPOSALS_PER_RUN) throw new Error(`At most ${MAX_PROPOSALS_PER_RUN} changes can be proposed at a time.`);
      const today = loginDayStore.istToday();
      const v = loginDay.validateCreate(db, { businessId: b.id, circle: input.circle, loginDate: input.login_date, callDate: today, schemeText: input.scheme_text });
      if (v.error) throw new Error(v.error.message);
      const { circle, loginDate, schemeText, callable } = v.value;
      const summary = `Phone ${callable} CSPs of the ${circle} circle now, about their login day on ${loginDate} (the call mentions: ${schemeText}). Calls start within about 5 minutes after you approve, and only between 9 am and 7 pm.`;
      const id = store.addProposal(db, { sessionId, runId, action: 'start_login_day', args: { business_id: b.id, circle, login_date: loginDate, scheme_text: schemeText }, summary });
      return { result: { proposal_id: id, callable, status: 'waiting for the operator to approve; no call is placed before that' }, step: { kind: 'proposal', title: `Asked you to approve calling ${callable} CSPs of ${circle}`, detail: summary } };
    }
    case 'propose_do_not_contact': {
      const b = pinnedBusiness(ctx);
      if (count(db, 'SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?', runId) >= MAX_PROPOSALS_PER_RUN) throw new Error(`At most ${MAX_PROPOSALS_PER_RUN} changes can be proposed at a time.`);
      const channel = input.channel || 'all';
      const status = input.status || 'opted_out';
      const norm = consentStore.normalise(input.contact);
      if (!norm) throw new Error('Give a 10-digit mobile number or an email address.');
      if (!consentStore.CHANNELS.includes(channel)) throw new Error(`channel must be one of ${consentStore.CHANNELS.join(', ')}`);
      if (!['opted_out', 'opted_in'].includes(status)) throw new Error('status must be opted_out or opted_in');
      const where = channel === 'all' ? 'on every channel (WhatsApp, email, calls, SMS)' : `on ${channel}`;
      const summary = status === 'opted_out'
        ? `Do not contact ${norm} ${where}${input.reason ? ` (${String(input.reason).slice(0, 120)})` : ''}. Every message and call TARA prepares will skip them.`
        : `Allow contacting ${norm} again ${where}.`;
      const id = store.addProposal(db, { sessionId, runId, action: 'do_not_contact', args: { business_id: b.id, contact: norm, channel, status, reason: input.reason ? String(input.reason).slice(0, 200) : null }, summary });
      return { result: { proposal_id: id, status: 'waiting for the person to approve' }, step: { kind: 'proposal', title: status === 'opted_out' ? `Asked you to approve: do not contact ${norm}` : `Asked you to approve contacting ${norm} again`, detail: summary } };
    }
    case 'propose_rule_schedule': {
      const b = pinnedBusiness(ctx);
      if (count(db, 'SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?', runId) >= MAX_PROPOSALS_PER_RUN) throw new Error(`At most ${MAX_PROPOSALS_PER_RUN} changes can be proposed at a time.`);
      const wanted = String(input.rule_name || '').replace(/^your rule:\s*/i, '').trim();
      const rows = db.prepare('SELECT id, name, enabled, cadence, time_of_day FROM job WHERE business_id = ? AND deleted_at IS NULL').all(b.id);
      const rule = rows.find((r) => r.name.toLowerCase() === wanted.toLowerCase()) || rows.filter((r) => r.name.toLowerCase().includes(wanted.toLowerCase()))[0];
      if (!rule) throw new Error(`There is no rule called “${wanted}” for ${b.name}. The rules are: ${rows.map((r) => r.name).join('; ')}`);
      const enabled = input.enabled !== false;
      let utc = null;
      if (input.time_ist) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(input.time_ist).trim());
        if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('time_ist must look like 11:00 (24-hour, India time).');
        const total = (Number(m[1]) * 60 + Number(m[2]) - 330 + 1440) % 1440;
        utc = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
      }
      const daily = Boolean(utc) && enabled;
      const summary = daily
        ? `Run the rule “${rule.name}” every day at ${String(input.time_ist).trim()} (India time).`
        : `Take the rule “${rule.name}” off the clock${enabled ? ' (it will only run when someone presses Run)' : ' and switch it off'}.`;
      const id = store.addProposal(db, { sessionId, runId, action: 'schedule_rule', args: { business_id: b.id, job_id: rule.id, rule_name: rule.name, cadence: daily ? 'daily' : 'manual', time_of_day: daily ? utc : null, enabled: daily ? true : enabled && rule.enabled === 1 }, summary });
      return { result: { proposal_id: id, status: 'waiting for the person to approve' }, step: { kind: 'proposal', title: `Asked you to approve: ${summary}`, detail: summary } };
    }
    case 'propose_create_business': {
      if (session.business_id) throw new Error('A new business can only be started from “Add a new business”.');
      if (ctx.actor.role !== 'operator') throw new Error('Only an operator can add a business.');
      if (count(db, 'SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?', runId) >= MAX_PROPOSALS_PER_RUN) throw new Error(`At most ${MAX_PROPOSALS_PER_RUN} changes can be proposed at a time.`);
      const args = { name: input.name, external_ref: input.external_ref, contact_email: input.contact_email, notes: input.notes };
      const summary = `Add a new business “${input.name}” (${input.external_ref})`;
      const id = store.addProposal(db, { sessionId, runId, action: 'create_business', args, summary });
      return { result: { proposal_id: id, status: 'waiting for the person to approve' }, step: { kind: 'proposal', title: `Asked you to approve adding “${input.name}”`, detail: summary } };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

module.exports = { canProposeAt, toolDefs, execute, runScopedSql, scopedTables, HIDDEN_TABLE, MAX_PROPOSALS_PER_RUN };
