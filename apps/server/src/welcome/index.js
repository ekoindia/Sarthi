'use strict';

// The welcome a person sees when they open TARA: greeted by name for the time of day, told what changed since they last looked, and given three
// suggestions built from today's numbers. A suggestion they have already been shown is not shown again while there are others, so each visit is
// different. Each suggestion can carry a ready instruction to an agent ("Use this"), which goes to the instruction box (instructions/index.js).
//   GET /api/v1/welcome?businessId=   -> { name, greeting, since, tips: [{ key, kind, text, suggest: { agent, text } | null }] }

const BASE_PATH = '/api/v1/welcome';
const TIPS_PER_VISIT = 3;
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };
const fmt = (n) => Math.round(n).toLocaleString('en-IN');
const lakh = (inr) => (inr >= 1e7 ? `₹${+(inr / 1e7).toFixed(2)} crore` : `₹${(inr / 1e5).toFixed(1)} lakh`);
// a stable number per person, situation and day: different people see a different mix, and the same person a new mix each day
const mix = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

// "vimal.khabya@eko.co.in" -> "Vimal"
function firstName(email) {
  const w = String(email || '').split('@')[0].split(/[._-]/)[0] || '';
  return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : 'there';
}

function greetingFor(nowMs) {
  const h = new Date(nowMs + 5.5 * 3600e3).getUTCHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const KEYS = [['txns', 'Transactions'], ['pmjdy', 'PMJDY'], ['apy', 'APY'], ['pmjjby', 'PMJJBY'], ['pmsby', 'PMSBY']];

// every suggestion TARA can make today, most important first; the key names the situation so the same one is not repeated
function pool(db, businessId, userId, nowMs, lastSeen) {
  const out = [];
  // 1. answers to this person's own instructions since they last looked
  const answered = safe(() => db.prepare("SELECT id, agent, text, status, answer, updated_at FROM agent_instruction WHERE business_id = ? AND user_id = ? AND status <> 'new' AND updated_at > ? ORDER BY updated_at DESC LIMIT 3").all(businessId, userId, lastSeen || 0), []);
  for (const a of answered) out.push({ key: `answer:${a.id}:${a.status}`, kind: 'answer', always: true, text: `Your instruction "${String(a.text).slice(0, 80)}" was ${a.status}${a.answer ? `: ${a.answer}` : '.'}`, suggest: null });
  const drafted = safe(() => db.prepare("SELECT id, text, ai_draft FROM agent_instruction WHERE business_id = ? AND user_id = ? AND ai_status = 'drafted' AND ai_at > ? ORDER BY ai_at DESC LIMIT 2").all(businessId, userId, lastSeen || 0), []);
  for (const a of drafted) out.push({ key: `draft:${a.id}`, kind: 'answer', always: true, text: `TARA has worked out a plan for your instruction "${String(a.text).slice(0, 80)}". It is waiting for an admin to approve it.`, suggest: null });

  // 2. the month against the goal
  const fc = safe(() => db.prepare("SELECT month, projected_inr, accrued_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId), null);
  const goal = safe(() => require('../businessSettings/store').monthlyGoal(db, businessId), 1e7);
  if (fc) {
    const gap = goal - fc.projected_inr;
    out.push({ key: `month:${fc.month}:${Math.round(fc.projected_inr / 1e5)}`, kind: 'month', text: `This month is heading for ${lakh(fc.projected_inr)} against the ${lakh(goal)} goal${gap > 0 ? `, ${lakh(gap)} short` : ', which meets it'}. Earned so far: ${lakh(fc.accrued_inr)}.`,
      suggest: gap > 0 ? { agent: 'monthly_plan', text: `We are ${lakh(gap)} short of the goal. Show which RMs and districts are furthest behind, and raise their call lists for the rest of the month.` } : null });
  }

  // 3. yesterday against the team plan: the line furthest behind
  const latest = safe(() => db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ? AND date < ?').get(businessId, istDate(nowMs)).d, null);
  const plan = latest ? safe(() => require('../reports/dailyLeaderReport').loadPlan(latest.slice(0, 7)), null) : null;
  const pd = plan ? plan.days.find((d) => d.date === latest) : null;
  if (pd && pd.kind !== 'Off') {
    const act = safe(() => db.prepare('SELECT SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby FROM src_daily WHERE business_id = ? AND date = ?').get(businessId, latest), null);
    const lines = act ? KEYS.filter(([k]) => pd[k] > 0).map(([k, name]) => ({ k, name, pct: Math.round(((act[k] || 0) / pd[k]) * 100), a: act[k] || 0, p: pd[k] })) : [];
    lines.sort((x, y) => x.pct - y.pct);
    if (lines[0] && lines[0].pct < 100) {
      const w = lines[0];
      out.push({ key: `yday:${latest}:${w.k}`, kind: 'plan', text: `On ${latest} ${w.name} was the furthest behind plan: ${fmt(w.a)} against ${fmt(w.p)} (${w.pct}%).`,
        suggest: { agent: w.k === 'txns' ? 'rm_planner' : 'product_agents', text: `${w.name} was ${w.pct}% of plan on ${latest}. Find the CSPs who usually do ${w.name} and have stopped, and put them first on the RM call list.` } });
    }
    const best = lines[lines.length - 1];
    if (best && best.pct >= 100) out.push({ key: `good:${latest}:${best.k}`, kind: 'good', text: `Good news: ${best.name} beat the plan on ${latest}, ${fmt(best.a)} against ${fmt(best.p)} (${best.pct}%).`, suggest: null });
  }

  // 4. RM calls nobody recorded
  const yd = addDays(istDate(nowMs), -1);
  const rm = safe(() => db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?").get(businessId, yd), null);
  if (rm && rm.n && rm.open > rm.n * 0.5) out.push({ key: `rmcalls:${yd}`, kind: 'team', text: `${fmt(rm.open)} of yesterday's ${fmt(rm.n)} RM calls were not recorded, so TARA cannot tell which calls worked.`,
    suggest: { agent: 'rm_planner', text: 'Remind each RM at noon of the calls they did not record, and show me who records the fewest.' } });

  // 5. the biggest ways to grow, and what is stuck (from the same briefing as the Today page)
  const b = safe(() => require('../today/briefing').build(db, businessId, nowMs), null);
  if (b) {
    for (const g of b.growth.slice(0, 5)) out.push({ key: `grow:${g.title}`, kind: 'growth', text: `${g.title}: ${g.worth}.`, suggest: { agent: /^Add CSPs|^Grow /.test(g.title) ? 'other' : 'rm_planner', text: /^Add CSPs|^Grow /.test(g.title) ? `${g.title}. Tell me how many CSPs to add there and which branches to start with.` : `Work on "${g.title}" this week: put the CSPs it names on the RM call list.` } });
    for (const s of b.stuck.slice(0, 3)) out.push({ key: `stuck:${s.agent}:${s.text.slice(0, 60)}`, kind: 'stuck', text: `${s.agent}: ${s.text}`, suggest: { agent: 'other', text: `Please look at this and fix it: ${s.text}` } });
    if (b.competition) for (const c of b.competition.items.slice(0, 3)) out.push({ key: `comp:${c.who}`, kind: 'competition', text: `Competition: ${c.who}. ${c.why_it_matters}`, suggest: null });
  }
  return out;
}

function build(db, { businessId, userId, email, nowMs = Date.now(), record = true }) {
  const seen = new Map(safe(() => db.prepare('SELECT tip_key, seen_at FROM welcome_seen WHERE user_id = ? AND business_id = ?').all(userId, businessId), []).map((r) => [r.tip_key, r.seen_at]));
  const lastSeen = [...seen.values()].reduce((m, v) => Math.max(m, v), 0) || null;
  const all = pool(db, businessId, userId, nowMs, lastSeen);
  const day = istDate(nowMs);
  const rank = (t) => (t.always ? -2 : t.kind === 'month' ? -1 : mix(`${userId}|${t.key}|${day}`));
  all.sort((x, y) => rank(x) - rank(y));
  const fresh = all.filter((t) => t.always || !seen.has(t.key));
  // not enough new ones: the ones seen longest ago come back
  const old = all.filter((t) => !t.always && seen.has(t.key)).sort((a, b) => seen.get(a.key) - seen.get(b.key));
  const tips = [...fresh, ...old].slice(0, TIPS_PER_VISIT);
  if (record && userId) {
    const up = db.prepare('INSERT INTO welcome_seen (user_id, business_id, tip_key, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, tip_key) DO UPDATE SET seen_at = excluded.seen_at');
    for (const t of tips) safe(() => up.run(userId, businessId, t.key, nowMs), null);
  }
  return {
    name: firstName(email),
    greeting: greetingFor(nowMs),
    since: lastSeen ? (nowMs - lastSeen < 3600e3 ? 'Welcome back.' : `Here is what is new since you last looked.`) : 'Welcome to TARA. Here is where things stand today.',
    tips: tips.map(({ key, kind, text, suggest }) => ({ key, kind, text, suggest })),
  };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (!['operator', 'business_admin', 'standard_user'].includes(a.role)) return err(403, 'forbidden', 'Not for this account.');
  const businessId = a.role === 'operator' ? query.businessId : a.businessId;
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  const u = ctx.db.prepare('SELECT email FROM user WHERE id = ?').get(a.userId);
  return { status: 200, body: build(ctx.db, { businessId, userId: a.userId, email: u && u.email, nowMs: ctx.now || Date.now() }) };
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, build, route, firstName, greetingFor, createHandler };
