'use strict';

const crypto = require('node:crypto');
const calendar = require('../jobs/rmPlan/calendar');
const planner = require('../jobs/rmPlan/planner');
const loginStore = require('../loginDay/store');

// A campaign: a few days in which every CSP of one circle is asked to enrol a set number of people in named schemes each day, worked through AI calls and
// messages, and followed every day against the dashboard database.
//
//   Draft       made and looked at first: how many CSPs, how many can be phoned, how many opted in to WhatsApp. Nothing goes out.
//   Activate    only an operator's activation schedules one AI-call day per campaign day (the existing Login Day calls, with the day's target in what the AI is told)
//               and turns on the campaign line in the daily scheme message of every CSP in the circle.
//   Progress    from the dashboard database's daily enrolments per CSP. It has each day only the morning after, so "through yesterday" is stated, and a CSP is
//               counted on target for a day only when it met every scheme's target that day. Over-delivery on one scheme does not cover a short one.
//   Reasons     for every CSP behind, the specific things the data shows: not transacting, selling but not these schemes, never reachable (not opted in, no phone),
//               a call that failed, no message sent.

const SCHEMES = [['apy', 'APY'], ['pmjjby', 'PMJJBY'], ['pmsby', 'PMSBY']];
const CHANNELS = ['whatsapp', 'ai_call'];
const MAX_DAYS = 14;
const IST_MS = 5.5 * 3600e3;
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const n0 = (v) => Math.round(v).toLocaleString('en-IN');

/** `days` working days from `start`, skipping Sundays: a campaign day is a day CSPs work. */
function datesFor(start, days, skipSundays = true) {
  const out = [];
  for (let d = start; out.length < days; d = calendar.addDays(d, 1)) {
    if (skipSundays && calendar.dayOfWeek(d) === 0) continue;
    out.push(d);
  }
  return out;
}

const row = (r) => r && {
  id: r.id, name: r.name, circle: r.circle, dates: JSON.parse(r.dates), channels: JSON.parse(r.channels), status: r.status, note: r.note,
  targets: { apy: r.apy_per_day, pmjjby: r.pmjjby_per_day, pmsby: r.pmsby_per_day }, created_by: r.created_by, created_at: r.created_at, activated_at: r.activated_at, cancelled_at: r.cancelled_at,
};
const get = (db, id) => row(db.prepare('SELECT * FROM campaign WHERE id = ?').get(id));
// the scheme campaigns the Campaigns screen tracks; the call-day campaigns made from a stand-alone Login Day (kind 'login_day') have no scheme targets and are not listed here
const list = (db, businessId) => db.prepare("SELECT * FROM campaign WHERE business_id = ? AND kind = 'scheme_push' ORDER BY created_at DESC LIMIT 50").all(businessId).map(row);

/** Everyone in the circle: their code, name, phone and whether they opted in to WhatsApp. */
function circleCsps(db, businessId, circle) {
  return db.prepare(`SELECT m.id AS me_id, m.external_ref AS code, m.full_name AS name, m.phone_e164 AS phone, m.whatsapp_opt_in AS wa
                       FROM micro_entrepreneur m JOIN csp_branch b ON b.external_ref = m.external_ref
                      WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active' AND b.lho = ? ORDER BY m.external_ref`).all(businessId, circle);
}

/** What a campaign would reach, before anything is made. */
function preview(db, businessId, circle) {
  const known = loginStore.listCircles(db, businessId).find((c) => c.circle === circle);
  if (!known) return { error: `There is no circle called "${circle}".` };
  const csps = circleCsps(db, businessId, circle);
  const since = istDate(Date.now() - 7 * 86400e3);
  const messaged = db.prepare(`SELECT COUNT(DISTINCT n.micro_entrepreneur_id) AS c FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id JOIN csp_branch b ON b.external_ref = m.external_ref
                                WHERE n.business_id = ? AND b.lho = ? AND n.status = 'included_in_export' AND n.scheduled_for >= ?`).get(businessId, circle, since).c;
  return { circle, csps: csps.length, callable: known.callable, not_callable: csps.length - known.callable, whatsapp_opted_in: csps.filter((c) => c.wa).length, messaged_in_last_7_days: messaged };
}

function validate(db, body, nowMs = Date.now()) {
  const bad = (message) => ({ error: message });
  const circle = String(body.circle || '').trim();
  if (!circle) return bad('Choose a circle.');
  if (!validDate(body.startDate)) return bad('Give the first campaign day as a date.');
  if (body.startDate < istDate(nowMs)) return bad('The campaign cannot start in the past.');
  const days = Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return bad(`A campaign runs 1 to ${MAX_DAYS} days.`);
  const targets = {};
  for (const [k, label] of SCHEMES) {
    const v = Number(body.targets && body.targets[k] !== undefined ? body.targets[k] : 0);
    if (!Number.isInteger(v) || v < 0 || v > 50) return bad(`${label} per day must be a whole number from 0 to 50.`);
    targets[k] = v;
  }
  if (!Object.values(targets).some((v) => v > 0)) return bad('Set a target for at least one scheme.');
  const channels = Array.isArray(body.channels) ? [...new Set(body.channels)] : [...CHANNELS];
  if (!channels.length || channels.some((c) => !CHANNELS.includes(c))) return bad('Choose whatsapp, ai_call or both.');
  const p = preview(db, body.businessId, circle);
  if (p.error) return bad(p.error);
  return { value: { circle, days, targets, channels, dates: datesFor(body.startDate, days, body.skipSundays !== false), name: String(body.name || '').trim().slice(0, 80) || `${circle} ${days}-day campaign` } };
}

function create(db, { businessId, body, actor, nowMs = Date.now() }) {
  const v = validate(db, { ...body, businessId }, nowMs);
  if (v.error) return v;
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO campaign (id, business_id, name, circle, dates, apy_per_day, pmjjby_per_day, pmsby_per_day, channels, status, note, created_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`).run(id, businessId, v.value.name, v.value.circle, JSON.stringify(v.value.dates), v.value.targets.apy, v.value.targets.pmjjby, v.value.targets.pmsby, JSON.stringify(v.value.channels), body.note ? String(body.note).slice(0, 300) : null, actor, nowMs);
  return { campaign: get(db, id), preview: preview(db, businessId, v.value.circle) };
}

/** The sentence the AI is told for a campaign day: short, as Login Day keeps it under 120 characters. */
const callText = (c) => `Aaj ka campaign target har CSP se: ${SCHEMES.filter(([k]) => c.targets[k] > 0).map(([k, l]) => `${l} ${c.targets[k]}`).join(', ')}`.slice(0, 120);

// ---- feeding the campaign to the circle's agent ------------------------------------------------------------------------------------------------------------
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (d) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;
const feedText = (c) => `Campaign "${c.name}" for ${c.circle}, ${short(c.dates[0])} to ${short(c.dates[c.dates.length - 1])} (${c.dates.length} days): every CSP is asked for ${SCHEMES.filter(([k]) => c.targets[k] > 0).map(([k, l]) => `${l} ${c.targets[k]}`).join(', ')} each day, worked through ${c.channels.map((ch) => (ch === 'ai_call' ? 'an AI call' : 'a WhatsApp message')).join(' and ')}. Help the CSPs that fall behind.`.slice(0, 1000);

/**
 * Gives the campaign to the circle's agent the way an operator's instruction is given, so it is held there and passed down to every agent below it (LHO, RBO, AO,
 * branch, and each CSP's own agent), and straight to the RMs and DCs who work those CSPs. Safe to run again: it does nothing when the circle's agent already holds it,
 * so it also repairs a campaign whose feed went missing.
 */
function feedHierarchy(db, id, { actor = null, nowMs = Date.now() } = {}) {
  const c = get(db, id);
  if (!c || (c.status !== 'active' && c.status !== 'draft')) return { fed: false, reason: 'not running' };
  const businessId = db.prepare('SELECT business_id FROM campaign WHERE id = ?').get(id).business_id;
  const { canonCircle } = require('../sourceSync/orgMap');
  const node = db.prepare("SELECT id, name FROM org_node WHERE business_id = ? AND level = 'circle' AND name = ? AND status <> 'retired'").get(businessId, canonCircle(c.circle) || c.circle);
  if (!node) return { fed: false, reason: `no circle agent called ${c.circle}` };
  const held = db.prepare("SELECT id FROM context_item WHERE business_id = ? AND kind = 'instruction' AND json_extract(payload, '$.campaign_id') = ? AND (valid_until IS NULL OR valid_until > ?)").get(businessId, id, nowMs);
  if (held) return { fed: true, already: true, node: node.name };
  const ins = require('./instructions');
  const r = ins.give(db, { businessId, nodeId: node.id, kind: 'info', text: feedText(c), until: c.dates[c.dates.length - 1], actor: actor || 'campaign', nowMs });
  if (r.error) return { fed: false, reason: r.error };
  db.prepare("UPDATE context_item SET payload = json_set(payload, '$.campaign_id', ?) WHERE id = ?").run(id, r.id);
  // the RMs and DCs who work these CSPs are a separate chain, so they are told straight from the circle's agent
  const put = db.prepare('INSERT OR IGNORE INTO agent_input (id, business_id, context_item_id, node_id, received_from_node_id, depth, csp_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  let field = 0;
  for (const [col, depth] of [['rm_id', 1], ['dc_id', 2]]) {
    for (const x of db.prepare(`SELECT o.${col} AS node_id, COUNT(*) AS n FROM csp_org o JOIN csp_branch b ON b.external_ref = o.csp_code WHERE o.business_id = ? AND b.lho = ? AND o.${col} IS NOT NULL GROUP BY o.${col}`).all(businessId, c.circle)) {
      put.run(crypto.randomUUID(), businessId, r.id, x.node_id, node.id, depth, x.n, `Received straight from the ${node.name} agent: applies to the ${x.n} ${c.circle} CSP${x.n === 1 ? '' : 's'} under this ${col === 'rm_id' ? 'RM' : 'DC'}.`, nowMs);
      field += 1;
    }
  }
  return { fed: true, already: false, node: node.name, context_id: r.id, reaches: r.reaches, field_agents: field };
}

/** Takes the campaign back off the circle's agent when it is cancelled. */
function withdrawFeed(db, id, { nowMs = Date.now() } = {}) {
  const businessId = db.prepare('SELECT business_id FROM campaign WHERE id = ?').get(id).business_id;
  const r = db.prepare("UPDATE context_item SET valid_until = ? WHERE business_id = ? AND kind = 'instruction' AND json_extract(payload, '$.campaign_id') = ? AND (valid_until IS NULL OR valid_until > ?)").run(nowMs - 1, businessId, id, nowMs);
  return { withdrawn: r.changes };
}

/** Schedules the AI calls (one Login Day per campaign day) and marks the campaign active; the message line starts by itself on the campaign days. */
function activate(db, { id, actor, nowMs = Date.now() }) {
  const c = get(db, id);
  if (!c) return { error: 'No such campaign.', status: 404 };
  if (c.status !== 'draft') return { error: `This campaign is already ${c.status}.`, status: 409 };
  const business = db.prepare('SELECT business_id FROM campaign WHERE id = ?').get(id).business_id;
  const today = istDate(nowMs);
  if (c.dates[0] < today) return { error: 'The first campaign day has already passed. Make a new campaign with a later start.', status: 422 };
  const made = []; const skipped = [];
  db.exec('SAVEPOINT campaign_activate');
  try {
    if (c.channels.includes('ai_call')) {
      for (const d of c.dates) {
        const dup = db.prepare("SELECT d.id FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE cp.business_id = ? AND cp.circle = ? AND d.date = ? AND d.call_status IN ('scheduled','calling')").get(business, c.circle, d);
        if (dup) { skipped.push({ date: d, reason: `${c.circle} already has calls planned for ${d}` }); continue; }
        const ld = loginStore.createLoginDay(db, { businessId: business, circle: c.circle, loginDate: d, callDate: d, schemeText: callText(c), userId: actor, campaignId: id });
        made.push({ date: d, login_day_id: ld.id });
      }
    }
    db.prepare("UPDATE campaign SET status = 'active', activated_at = ? WHERE id = ?").run(nowMs, id);
    db.exec('RELEASE campaign_activate');
  } catch (e) { db.exec('ROLLBACK TO campaign_activate; RELEASE campaign_activate'); throw e; }
  let fed = null;
  try { fed = feedHierarchy(db, id, { actor, nowMs }); } catch (e) { fed = { fed: false, reason: e.message }; }
  return { campaign: get(db, id), ai_call_days: made, ai_call_days_skipped: skipped, fed_to_circle_agent: fed };
}

function cancel(db, { id, nowMs = Date.now() }) {
  const c = get(db, id);
  if (!c) return { error: 'No such campaign.', status: 404 };
  if (c.status === 'cancelled' || c.status === 'done') return { error: `This campaign is already ${c.status}.`, status: 409 };
  for (const l of db.prepare('SELECT id FROM campaign_day WHERE campaign_id = ? AND call_status IS NOT NULL').all(id)) loginStore.cancelLoginDay(db, l.id);
  db.prepare("UPDATE campaign SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(nowMs, id);
  withdrawFeed(db, id, { nowMs });
  return { campaign: get(db, id) };
}

// ---- the line in the daily scheme message --------------------------------------------------------------------------------------------------------------------
const LINE = /Campaign Din (\d+)\/(\d+): aaj aapko (.+?) karna hai\. Kal tak aapne (.+?) kiya\. (\d+) din ka target (.+?)\./;
const pair = (label, n) => `${label} ${n}`;
const parsePairs = (text) => Object.fromEntries([...text.matchAll(/(APY|PMJJBY|PMSBY) (\d+)/g)].map((m) => [m[1].toLowerCase(), Number(m[2])]));

/** The campaign line for one CSP today, or null when there is no active campaign for its circle today. Built from the dashboard database, never from memory. */
function lineFor(db, meId, { nowMs = Date.now(), channel = 'whatsapp' } = {}) {
  const today = istDate(nowMs);
  const active = db.prepare("SELECT * FROM campaign WHERE status = 'active' AND kind = 'scheme_push'").all();
  if (!active.length) return null;
  const me = db.prepare('SELECT business_id, external_ref FROM micro_entrepreneur WHERE id = ?').get(meId);
  if (!me) return null;
  const circle = (db.prepare('SELECT lho FROM csp_branch WHERE external_ref = ?').get(me.external_ref) || {}).lho;
  const c = active.map(row).find((x) => x.circle === circle && x.dates.includes(today) && db.prepare('SELECT 1 FROM campaign WHERE id = ? AND business_id = ?').get(x.id, me.business_id));
  if (!c || !c.channels.includes(channel)) return null;
  const idx = c.dates.indexOf(today);
  const earlier = c.dates.slice(0, idx);
  const done = Object.fromEntries(SCHEMES.map(([k]) => [k, 0]));
  if (earlier.length) {
    const r = db.prepare(`SELECT COALESCE(SUM(apy), 0) AS apy, COALESCE(SUM(pmjjby), 0) AS pmjjby, COALESCE(SUM(pmsby), 0) AS pmsby FROM src_daily WHERE business_id = ? AND code = ? AND date IN (${earlier.map(() => '?').join(',')})`).get(me.business_id, me.external_ref, ...earlier);
    for (const [k] of SCHEMES) done[k] = r[k];
  }
  const used = SCHEMES.filter(([k]) => c.targets[k] > 0);
  return `Campaign Din ${idx + 1}/${c.dates.length}: aaj aapko ${used.map(([k, l]) => pair(l, c.targets[k])).join(', ')} karna hai. Kal tak aapne ${used.map(([k, l]) => pair(l, done[k])).join(', ')} kiya. ${c.dates.length} din ka target ${used.map(([k, l]) => pair(l, c.targets[k] * c.dates.length)).join(', ')}.`;
}

/**
 * The scheme a CSP should be told to focus on today because of a campaign: the one furthest short of what the campaign has asked of it so far. This is what makes the
 * daily scheme message (which carries the campaign line) go to every CSP of the circle, instead of only those whose own focus happened to be a scheme.
 */
function focusFor(db, businessId, cspCode, { nowMs = Date.now() } = {}) {
  const today = istDate(nowMs);
  const active = db.prepare("SELECT * FROM campaign WHERE status = 'active' AND kind = 'scheme_push' AND business_id = ?").all(businessId).map(row);
  if (!active.length) return null;
  const circle = (db.prepare('SELECT lho FROM csp_branch WHERE external_ref = ?').get(cspCode) || {}).lho;
  const c = active.find((x) => x.circle === circle && x.dates.includes(today) && x.channels.includes('whatsapp'));
  if (!c) return null;
  const idx = c.dates.indexOf(today);
  const earlier = c.dates.slice(0, idx);
  const done = Object.fromEntries(SCHEMES.map(([k]) => [k, 0]));
  if (earlier.length) {
    const r = db.prepare(`SELECT COALESCE(SUM(apy), 0) AS apy, COALESCE(SUM(pmjjby), 0) AS pmjjby, COALESCE(SUM(pmsby), 0) AS pmsby FROM src_daily WHERE business_id = ? AND code = ? AND date IN (${earlier.map(() => '?').join(',')})`).get(businessId, cspCode, ...earlier);
    for (const [k] of SCHEMES) done[k] = r[k];
  }
  const gaps = SCHEMES.filter(([k]) => c.targets[k] > 0).map(([k, l]) => ({ k, l, gap: c.targets[k] * (idx + 1) - done[k] })).sort((a, b) => b.gap - a.gap);
  const top = gaps[0];
  return top ? { product: top.k, text: `Campaign day ${idx + 1} of ${c.dates.length}: ${top.l} is furthest short (${top.gap} still to do)` } : null;
}

/** The last gate's check: a campaign line in a message must carry the campaign's own targets and the dashboard database's own counts. */
function verifyLine(db, { text, meId, nowMs = Date.now() }) {
  const m = LINE.exec(text);
  if (!m) return { present: false };
  const expected = lineFor(db, meId, { nowMs });
  if (!expected) return { present: true, problems: ['the message carries a campaign line but no campaign is active for this CSP today'] };
  const e = LINE.exec(expected);
  const problems = [];
  if (m[1] !== e[1] || m[2] !== e[2]) problems.push(`campaign day says ${m[1]}/${m[2]}, today is ${e[1]}/${e[2]}`);
  const sayT = parsePairs(m[3]); const wantT = parsePairs(e[3]);
  for (const k of Object.keys(wantT)) if (sayT[k] !== wantT[k]) problems.push(`${k.toUpperCase()} target says ${sayT[k]}, the campaign has ${wantT[k]}`);
  const sayD = parsePairs(m[4]); const wantD = parsePairs(e[4]);
  for (const k of Object.keys(wantD)) if (sayD[k] !== wantD[k]) problems.push(`${k.toUpperCase()} done says ${sayD[k]}, the dashboard database has ${wantD[k]}`);
  return { present: true, problems };
}

// ---- progress ------------------------------------------------------------------------------------------------------------------------------------------------
/** Where a campaign stands, from the dashboard database: per day, per scheme, per CSP, with the specific reasons for each CSP that is behind. */
function progress(db, id, { nowMs = Date.now(), only = null } = {}) {
  const c = get(db, id);
  if (!c) return { error: 'No such campaign.', status: 404 };
  const businessId = db.prepare('SELECT business_id FROM campaign WHERE id = ?').get(id).business_id;
  const today = istDate(nowMs);
  const asOf = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d || null;
  // `only` limits it to some CSPs of the circle: the part of the hierarchy being looked at, or one CSP
  const csps = circleCsps(db, businessId, c.circle).filter((x) => !only || only.has(x.code));
  const codes = csps.map((x) => x.code);
  const T = c.targets;
  const ready = (d) => asOf !== null && d <= asOf;

  const ph = codes.map(() => '?').join(',');
  const rows = codes.length ? db.prepare(`SELECT code, date, apy, pmjjby, pmsby, txn_count FROM src_daily WHERE business_id = ? AND code IN (${ph}) AND date BETWEEN ? AND ?`).all(businessId, ...codes, c.dates[0], c.dates[c.dates.length - 1]) : [];
  const by = new Map(); // code|date -> row
  for (const r of rows) by.set(`${r.code}|${r.date}`, r);
  const sent = new Map(db.prepare(`SELECT m.external_ref AS code, n.scheduled_for AS date, COUNT(*) AS n FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id
                                    WHERE n.business_id = ? AND n.status = 'included_in_export' AND n.scheduled_for BETWEEN ? AND ? GROUP BY m.external_ref, n.scheduled_for`).all(businessId, c.dates[0], c.dates[c.dates.length - 1]).map((r) => [`${r.code}|${r.date}`, r.n]));
  const calls = new Map(db.prepare(`SELECT lc.csp_code AS code, ld.date AS date, lc.status AS status, lc.result AS result FROM campaign_call lc JOIN campaign_day ld ON ld.id = lc.day_id WHERE ld.campaign_id = ?`).all(id).map((r) => [`${r.code}|${r.date}`, r]));

  const days = c.dates.map((d) => {
    const isReady = ready(d);
    const per = Object.fromEntries(SCHEMES.map(([k]) => [k, { target: T[k] * csps.length, done: 0, credited: 0 }]));
    let met = 0; let messaged = 0; let called = 0;
    for (const x of csps) {
      const r = by.get(`${x.code}|${d}`);
      let all = true;
      for (const [k] of SCHEMES) {
        if (T[k] === 0) continue;
        const v = r ? r[k] : 0;
        per[k].done += v; per[k].credited += Math.min(v, T[k]);
        if (v < T[k]) all = false;
      }
      if (isReady && all) met += 1;
      if (sent.get(`${x.code}|${d}`)) messaged += 1;
      const call = calls.get(`${x.code}|${d}`);
      if (call && (call.status === 'queued' || call.status === 'claimed')) called += 1;
    }
    return { date: d, state: d < today ? 'past' : d === today ? 'today' : 'upcoming', data_ready: isReady, csps: csps.length, met_all: isReady ? met : null, per_scheme: per, messaged, called };
  });

  const readyDays = days.filter((d) => d.data_ready);
  const totals = Object.fromEntries(SCHEMES.map(([k, label]) => {
    const target = T[k] * csps.length * readyDays.length;
    const credited = readyDays.reduce((a, d) => a + d.per_scheme[k].credited, 0);
    const done = readyDays.reduce((a, d) => a + d.per_scheme[k].done, 0);
    return [k, { label, per_day: T[k], target, done, credited, pct: target ? Math.round((credited / target) * 1000) / 10 : null }];
  }));

  // every CSP against its own targets over the days the dashboard database has
  const people = csps.map((x) => {
    const mine = Object.fromEntries(SCHEMES.map(([k]) => [k, readyDays.reduce((a, d) => a + ((by.get(`${x.code}|${d.date}`) || {})[k] || 0), 0)]));
    const need = Object.fromEntries(SCHEMES.map(([k]) => [k, T[k] * readyDays.length]));
    const gap = SCHEMES.reduce((a, [k]) => a + Math.max(0, need[k] - mine[k]), 0);
    const daysMet = readyDays.filter((d) => SCHEMES.every(([k]) => T[k] === 0 || ((by.get(`${x.code}|${d.date}`) || {})[k] || 0) >= T[k])).length;
    const txns = readyDays.reduce((a, d) => a + ((by.get(`${x.code}|${d.date}`) || {}).txn_count || 0), 0);
    const msgs = days.reduce((a, d) => a + (sent.get(`${x.code}|${d.date}`) || 0), 0);
    const callRows = days.map((d) => calls.get(`${x.code}|${d.date}`)).filter(Boolean);
    return { code: x.code, name: x.name, done: mine, need, gap, days_met: daysMet, txns, wa: Boolean(x.wa), phone: Boolean(x.phone), messages: msgs, calls: callRows.map((r) => r.status), call_results: callRows.filter((r) => r.result).length };
  });
  const behind = people.filter((p) => readyDays.length > 0 && p.gap > 0).sort((a, b) => b.gap - a.gap);
  const why = (p) => {
    const r = [];
    if (p.txns === 0) r.push(`Did no transactions at all in the ${readyDays.length} campaign day${readyDays.length === 1 ? '' : 's'} counted, so this CSP is not working, whatever it was asked.`);
    else for (const [k, label] of SCHEMES) if (T[k] > 0 && p.done[k] === 0) r.push(`Transacting (${n0(p.txns)}) but sold no ${label}: needed ${p.need[k]}.`);
    for (const [k, label] of SCHEMES) if (T[k] > 0 && p.done[k] > 0 && p.done[k] < p.need[k]) r.push(`${label}: ${p.done[k]} of ${p.need[k]}.`);
    if (!p.wa) r.push('Not opted in to WhatsApp, so no campaign message could be sent.');
    else if (c.channels.includes('whatsapp') && p.messages === 0) r.push('No campaign message was sent to this CSP yet.');
    if (c.channels.includes('ai_call')) {
      if (!p.phone) r.push('No phone number on file, so the AI could not call.');
      else if (p.calls.includes('failed')) r.push('The AI call hand-over failed, so the call may not have been placed.');
      else if (p.calls.includes('skipped')) r.push('The AI call was skipped (no usable number or on the do-not-contact list).');
      else if (p.calls.includes('queued') && p.call_results === 0) r.push('The AI call was handed over but nothing has come back, so what the CSP said is not known.');
      else if (p.calls.length === 0 && c.status === 'active') r.push('No AI call has been planned for this CSP yet.');
    }
    return r;
  };

  const lastReady = readyDays[readyDays.length - 1] || null;
  const dayNo = days.filter((d) => d.date <= today).length;
  const allMet = lastReady ? lastReady.met_all : null;
  const headline = !readyDays.length
    ? `Day ${Math.max(1, dayNo)} of ${days.length}. The dashboard database has none of the campaign days yet, so there is nothing to measure; it arrives the morning after each day.`
    : `Through ${asOf && asOf < c.dates[c.dates.length - 1] ? asOf : c.dates[c.dates.length - 1]}: ${n0(allMet)} of ${n0(csps.length)} CSPs met every target on the latest counted day (${lastReady.date}). ${SCHEMES.filter(([k]) => T[k] > 0).map(([k, l]) => `${l} ${totals[k].pct}% of target`).join(', ')}.`;

  return {
    campaign: c, as_of: asOf, today, csps: csps.length, days, totals, headline, day_no: dayNo, total_days: days.length,
    reach: { whatsapp_opted_in: csps.filter((x) => x.wa).length, with_phone: csps.filter((x) => x.phone).length, messaged_any: people.filter((p) => p.messages > 0).length, called_any: people.filter((p) => p.calls.some((s) => s === 'queued')).length, call_results: people.filter((p) => p.call_results > 0).length },
    behind_count: behind.length, behind: behind.slice(0, 40).map((p) => ({ code: p.code, name: p.name, gap: p.gap, days_met: p.days_met, done: p.done, need: p.need, reasons: why(p) })),
    on_track: people.filter((p) => readyDays.length > 0 && p.gap === 0).length,
    notes: ['Progress comes from the dashboard database, which has each day only the morning after. A CSP is on target for a day only when it met every scheme\'s target that day; selling more of one scheme does not cover a short one.'],
  };
}

/** The campaigns that reach some CSPs of a part of the hierarchy, measured for those CSPs only. */
function forNode(db, businessId, codes, { nowMs = Date.now() } = {}) {
  const set = new Set(codes);
  if (!set.size) return [];
  const out = [];
  for (const c of list(db, businessId).filter((x) => x.status !== 'cancelled')) {
    const inside = circleCsps(db, businessId, c.circle).filter((x) => set.has(x.code));
    if (!inside.length) continue;
    const p = progress(db, c.id, { nowMs, only: new Set(inside.map((x) => x.code)) });
    out.push({ ...p, scope_csps: inside.length });
  }
  return out;
}

/** One CSP's own campaign record: each day's target and what it did, the message it was sent (the exact line) and the call it was handed to. */
function forCsp(db, businessId, cspCode, { nowMs = Date.now() } = {}) {
  const me = db.prepare('SELECT id FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL').get(businessId, cspCode);
  if (!me) return [];
  const out = [];
  for (const c of list(db, businessId).filter((x) => x.status !== 'cancelled')) {
    const p = progress(db, c.id, { nowMs, only: new Set([cspCode]) });
    if (!p.csps) continue;
    const calls = new Map(db.prepare('SELECT ld.date AS date, lc.status AS status, lc.result AS result FROM campaign_call lc JOIN campaign_day ld ON ld.id = lc.day_id WHERE ld.campaign_id = ? AND lc.csp_code = ?').all(c.id, cspCode).map((r) => [r.date, r]));
    const sentOn = new Map(db.prepare(`SELECT scheduled_for AS date, COUNT(*) AS n FROM nudge WHERE micro_entrepreneur_id = ? AND status = 'included_in_export' AND scheduled_for BETWEEN ? AND ? GROUP BY scheduled_for`).all(me.id, c.dates[0], c.dates[c.dates.length - 1]).map((r) => [r.date, r.n]));
    const rowsByDate = new Map(db.prepare(`SELECT date, apy, pmjjby, pmsby FROM src_daily WHERE business_id = ? AND code = ? AND date BETWEEN ? AND ?`).all(businessId, cspCode, c.dates[0], c.dates[c.dates.length - 1]).map((r) => [r.date, r]));
    const days = c.dates.map((d) => {
      const ready = p.as_of !== null && d <= p.as_of;
      const r = rowsByDate.get(d) || { apy: 0, pmjjby: 0, pmsby: 0 };
      const call = calls.get(d) || null;
      return {
        date: d, state: d < istDate(nowMs) ? 'past' : d === istDate(nowMs) ? 'today' : 'upcoming', targets: c.targets,
        done: ready ? { apy: r.apy, pmjjby: r.pmjjby, pmsby: r.pmsby } : null,
        met: ready ? SCHEMES.every(([k]) => c.targets[k] === 0 || r[k] >= c.targets[k]) : null,
        message: { sent: sentOn.get(d) || 0, line: c.status === 'draft' ? null : lineAsOf(db, me.id, c, d) },
        call: call ? { status: call.status, result: Boolean(call.result) } : null,
      };
    });
    out.push({ campaign: c, as_of: p.as_of, days, reasons: (p.behind[0] || { reasons: [] }).reasons, gap: (p.behind[0] || { gap: 0 }).gap, days_met: days.filter((d) => d.met).length });
  }
  return out;
}
/** The line this CSP's message carried (or will carry) on a campaign day, rebuilt from the figures the morning of that day. */
function lineAsOf(db, meId, c, date) {
  const was = db.prepare('SELECT status FROM campaign WHERE id = ?').get(c.id).status;
  if (was !== 'active' && was !== 'done') return null;
  // lineFor reads only active campaigns; a finished one is shown by building the same text from its own figures
  if (was === 'active') return lineFor(db, meId, { nowMs: Date.parse(`${date}T06:00:00Z`) });
  return null;
}

/** Rewrites the per-day rows from the latest figures, and closes a campaign once its last day's figures are in. */
function refresh(db, id, { nowMs = Date.now() } = {}) {
  const p = progress(db, id, { nowMs });
  if (p.error) return p;
  const up = db.prepare(`INSERT INTO campaign_day (id, campaign_id, date, data_ready, csps, met_all, apy_done, pmjjby_done, pmsby_done, apy_target, pmjjby_target, pmsby_target, messaged, called, computed_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT (campaign_id, date) DO UPDATE SET data_ready = excluded.data_ready, csps = excluded.csps, met_all = excluded.met_all, apy_done = excluded.apy_done, pmjjby_done = excluded.pmjjby_done,
                           pmsby_done = excluded.pmsby_done, apy_target = excluded.apy_target, pmjjby_target = excluded.pmjjby_target, pmsby_target = excluded.pmsby_target, messaged = excluded.messaged, called = excluded.called, computed_at = excluded.computed_at`);
  for (const d of p.days) up.run(crypto.randomUUID(), id, d.date, d.data_ready ? 1 : 0, d.csps, d.met_all || 0, d.per_scheme.apy.done, d.per_scheme.pmjjby.done, d.per_scheme.pmsby.done, d.per_scheme.apy.target, d.per_scheme.pmjjby.target, d.per_scheme.pmsby.target, d.messaged, d.called, nowMs);
  if (p.campaign.status === 'active' && p.days.every((d) => d.data_ready)) db.prepare("UPDATE campaign SET status = 'done' WHERE id = ?").run(id);
  return { id, days: p.days.length };
}

/** Called after each daily copy: every active campaign's per-day rows are rewritten with the new figures. */
function refreshAll(db, businessId, { nowMs = Date.now() } = {}) {
  const ids = db.prepare("SELECT id FROM campaign WHERE business_id = ? AND status = 'active' AND kind = 'scheme_push'").all(businessId).map((r) => r.id);
  let fed = 0;
  for (const id of ids) {
    refresh(db, id, { nowMs });
    try { if (feedHierarchy(db, id, { nowMs }).fed) fed += 1; } catch { /* the measuring above is what matters */ }
  }
  return { refreshed: ids.length, held_by_circle_agent: fed };
}

module.exports = { SCHEMES, validate, feedHierarchy, withdrawFeed, forNode, forCsp, focusFor, create, get, list, preview, activate, cancel, progress, refresh, refreshAll, lineFor, verifyLine, datesFor, callText, LINE };
