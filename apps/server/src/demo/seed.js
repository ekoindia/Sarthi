'use strict';

// A SAMPLE business for demos: "Demo Network", with made-up partners and a month of plausible activity, so every screen shows
// something real-looking without any customer data. Safe by construction — nothing here can ever message or call anyone:
//   * no ACTIVE goals and no sheet sync (the only ways the job schedulers find a business), so no job ever plans for it;
//   * every message and call row is already finished history; nothing is 'planned', 'claimed' or waiting to go out;
//   * partners have no phone number and no email address.
// Running it again resets the demo business to a fresh copy; it never touches any other business.

const crypto = require('node:crypto');
const settings = require('../businessSettings/store');
const activity = require('../activity');

const BUSINESS_ID = 'demo-network';
const DAY = 86400e3;
const IST = 5.5 * 3600e3;

const FIRST = ['Asha', 'Bimal', 'Chitra', 'Deepak', 'Esha', 'Farhan', 'Geeta', 'Harish', 'Indu', 'Jatin', 'Kavita', 'Lokesh', 'Meena', 'Naveen', 'Omana', 'Pradeep', 'Qamar', 'Rina', 'Sunil', 'Tara', 'Uday', 'Vimla', 'Waseem', 'Yamini', 'Zoya'];
const LAST = ['Verma', 'Nair', 'Gill', 'Rao', 'Khan', 'Das', 'Mehta', 'Joshi', 'Patel', 'Iyer', 'Singh', 'Roy'];
const RMS = ['Demo RM Asha', 'Demo RM Vikram', 'Demo RM Neha'];
const CIRCLES = ['Demo North', 'Demo South'];
const PRODUCTS = [{ ref: 'demo-pmjjby', name: 'PMJJBY' }, { ref: 'demo-pmsby', name: 'PMSBY' }, { ref: 'demo-apy', name: 'APY' }];

const istDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const istMidnight = (ms) => Math.floor((ms + IST) / DAY) * DAY - IST;
const uid = () => crypto.randomUUID();

// small deterministic pseudo-random, so a refresh gives the same sample every time
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function reset(db) {
  const del = (sql) => db.prepare(sql).run(BUSINESS_ID);
  // children first
  del('DELETE FROM nudge WHERE business_id = ?');
  del('DELETE FROM agent_plan WHERE business_id = ?');
  del('DELETE FROM goal WHERE business_id = ?');
  del('DELETE FROM csp_focus_digest_action WHERE business_id = ?');
  del('DELETE FROM csp_inactivity_action WHERE business_id = ?');
  del('DELETE FROM csp_rural_commission_action WHERE business_id = ?');
  del('DELETE FROM campaign_call_question WHERE call_row_id IN (SELECT id FROM campaign_call WHERE business_id = ?)');
  del('DELETE FROM campaign_call WHERE business_id = ?');
  del('DELETE FROM campaign WHERE business_id = ?'); // its days (and any calls left) go with it
  del('DELETE FROM rm_daily_plan WHERE business_id = ?');
  del('DELETE FROM rm_plan_run WHERE business_id = ?');
  del('DELETE FROM growth_run WHERE business_id = ?');
  del('DELETE FROM opportunity WHERE business_id = ?');
  del('DELETE FROM opportunity_run WHERE business_id = ?');
  del('DELETE FROM forecast_daily WHERE business_id = ?');
  del('DELETE FROM forecast_month WHERE business_id = ?');
  del('DELETE FROM forecast_run WHERE business_id = ?');
  del('DELETE FROM workspace_proposal WHERE session_id IN (SELECT id FROM workspace_session WHERE business_id = ?)');
  del('DELETE FROM workspace_message WHERE session_id IN (SELECT id FROM workspace_session WHERE business_id = ?)');
  del('DELETE FROM workspace_session WHERE business_id = ?');
  del('DELETE FROM contact_consent WHERE business_id = ?');
  del('DELETE FROM business_setting WHERE business_id = ?');
  db.prepare("DELETE FROM csp_branch WHERE external_ref LIKE 'DEMO-%'").run();
  del('DELETE FROM micro_entrepreneur WHERE business_id = ?');
  del('DELETE FROM product_activity WHERE business_id = ?');
}

function seedDemo(db, { now = Date.now(), actor = null } = {}) {
  const rand = rng(20261019);
  db.exec('BEGIN');
  try {
    const exists = db.prepare('SELECT 1 FROM business WHERE id = ?').get(BUSINESS_ID);
    if (exists) reset(db);
    else {
      db.prepare("INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, notes, created_at, created_by, updated_at, updated_by) VALUES (?, 'DEMO', 'Demo Network (sample data)', 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[\"whatsapp\",\"email\",\"call\"]', 'Sample business for demos. Made-up partners and figures; nothing here is ever sent.', ?, 'demo', ?, 'demo')")
        .run(BUSINESS_ID, now, now);
    }
    settings.set(db, BUSINESS_ID, { monthly_goal_inr: 25_00_000, partner_label: 'agent' }, 'demo', now);

    // ---- products and partners ----
    const insPa = db.prepare("INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, is_active, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'product', 'txn_count', 'count', 1, ?, 'demo', ?, 'demo')");
    const pa = PRODUCTS.map((p) => { const id = uid(); insPa.run(id, BUSINESS_ID, p.ref, p.name, now, now); return { id, name: p.name }; });
    const insMe = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'active', ?, 'demo', ?, 'demo')");
    const insBr = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, ?, ?, 'Demo District', 'Demo State', 'Demo RBO', ?, 'Demo')");
    const partners = [];
    for (let i = 0; i < 36; i += 1) {
      const ref = `DEMO-${String(i + 1).padStart(3, '0')}`;
      const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 5) % LAST.length]}`;
      const id = uid();
      insMe.run(id, BUSINESS_ID, ref, name, RMS[i % RMS.length], now, now);
      insBr.run(ref, name, String(1000 + i), `Demo Branch ${1 + (i % 6)}`, CIRCLES[i % 2]);
      partners.push({ id, ref, name, rm: RMS[i % RMS.length] });
    }

    // ---- goals (paused: finished history, never planned for) and the messages that went out ----
    const insGoal = db.prepare("INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, direction, due_date, starts_on, status, current_period_start, current_period_end, progress_value, progress_pct, pace_status, progress_updated_at, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 'one_time', 'txn_count', ?, 'count', 'increase', '2099-01-01', ?, 'paused', ?, ?, ?, ?, ?, ?, ?, 'demo', ?, 'demo')");
    const insPlan = db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 'verified', ?, ?, ?, 0, 0, ?, ?, 'demo', ?, 'demo')");
    const insNudge = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', 'hi', 'sent', ?, ?, 'demo', ?, 'demo')");
    const t0 = istMidnight(now);
    const monthStart = istDate(now).slice(0, 8) + '01';
    const paces = ['on_track', 'on_track', 'at_risk', 'achieved', 'missed'];
    for (const [i, p] of partners.entries()) {
      const product = pa[i % pa.length];
      const target = 10 + (i % 5) * 5;
      const done = Math.round(target * (0.2 + rand() * 0.9));
      const goalId = uid();
      insGoal.run(goalId, BUSINESS_ID, `DEMO-G-${i + 1}`, p.id, product.id, `${product.name} this month`, target, monthStart, monthStart, '2099-01-01', done, Math.min(100, Math.round((done / target) * 100)), paces[i % paces.length], now - DAY, now, now);
      const planId = uid();
      insPlan.run(planId, BUSINESS_ID, goalId, p.id, istDate(now), `${p.name} is ${Math.max(0, target - done)} short of the ${product.name} target.`, i % 3 === 0 ? 'email' : 'whatsapp', now, now, now);
      // two messages in the last 7 days, spread over the days
      for (let k = 0; k < 2; k += 1) {
        const dayBack = Math.floor(rand() * 7);
        const at = t0 - dayBack * DAY + (9 + Math.floor(rand() * 8)) * 3600e3;
        const channel = (i + k) % 3 === 0 ? 'email' : 'whatsapp';
        insNudge.run(uid(), BUSINESS_ID, planId, goalId, p.id, channel, `${p.name}, ${product.name}: ${done} of ${target} done`, `${Math.max(0, target - done)} more ${product.name} this month closes the gap.`, 'Do one today.', istDate(at), at, at, at);
      }
    }

    // ---- this month's commission, day by day, against the goal ----
    const insF = db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, ?, ?, 'business', 'all', ?, ?, ?, ?, ?)");
    const label = new Date(now + IST).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    const dayOfMonth = Number(istDate(now).slice(8));
    const daysInMonth = new Date(Date.UTC(Number(istDate(now).slice(0, 4)), Number(istDate(now).slice(5, 7)), 0)).getUTCDate();
    let acc = 0;
    for (let d = 1; d < dayOfMonth; d += 1) {
      acc += 60_000 + Math.round(rand() * 26_000);
      const asOf = `${istDate(now).slice(0, 8)}${String(d).padStart(2, '0')}`;
      const projected = Math.round((acc / d) * daysInMonth);
      insF.run(BUSINESS_ID, label, asOf, d * 120, acc, daysInMonth * 120, projected, now);
    }
    db.prepare("INSERT INTO forecast_run (id, business_id, trigger, started_at, finished_at, status, detail) VALUES (?, ?, 'demo', ?, ?, 'completed', '{}')").run(uid(), BUSINESS_ID, now - 3600e3, now - 3500e3);

    // ---- the agents' own history ----
    const insSara = db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'messaged', ?, 'demo')");
    const insEyes = db.prepare("INSERT INTO csp_inactivity_action (id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, escalated, created_at, created_by) VALUES (?, ?, ?, 5, ?, 'messaged', 0, ?, 'demo')");
    for (const [i, p] of partners.slice(0, 22).entries()) insSara.run(uid(), BUSINESS_ID, p.id, istDate(now), pa[i % pa.length].name, t0 + (9 + (i % 5)) * 3600e3);
    for (const [i, p] of partners.slice(0, 4).entries()) insEyes.run(uid(), BUSINESS_ID, p.id, 5 + i, t0 + (10 + i) * 3600e3);

    const insRun = (table, extra = '') => db.prepare(`INSERT INTO ${table} (id, business_id, trigger, started_at, finished_at, status${extra ? ', ' + extra.split('|')[0] : ''}) VALUES (?, ?, 'demo', ?, ?, 'completed'${extra ? ', ' + extra.split('|')[1] : ''})`).run(uid(), BUSINESS_ID, now - 7200e3, now - 7100e3);
    insRun('growth_run');
    insRun('opportunity_run');
    db.prepare("INSERT INTO rm_plan_run (id, business_id, plan_date, trigger, started_at, finished_at, status, rms, calls) VALUES (?, ?, ?, 'demo', ?, ?, 'completed', 3, 12)").run(uid(), BUSINESS_ID, istDate(now), now - 7200e3, now - 7100e3);

    const insOpp = db.prepare("INSERT INTO opportunity (business_id, as_of, lever_key, title, monthly_inr, realistic_inr, realistic_note, csp_count, basis, how, detail, computed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'data', ?, '{}', ?)");
    insOpp.run(BUSINESS_ID, istDate(now - DAY), 'dormant', 'Revive agents who have gone quiet', 420_000, 180_000, 'About 40% usually respond within a week.', 9, 'Call them first; the RM plan lists who and what to say.', now);
    insOpp.run(BUSINESS_ID, istDate(now - DAY), 'slab', 'Push agents just below the next commission slab', 310_000, 150_000, 'Only those within 15% of the slab count.', 6, 'Share the exact number of transactions needed.', now);
    insOpp.run(BUSINESS_ID, istDate(now - DAY), 'scheme', 'Cross-sell PMJJBY to active agents', 260_000, 110_000, null, 14, 'WhatsApp the scheme focus with one clear step.', now);

    const insRm = db.prepare("INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'high', 20, 1500, ?, ?, '[]', ?, ?, ?)");
    for (const [i, p] of partners.slice(0, 12).entries()) {
      insRm.run(uid(), BUSINESS_ID, istDate(now), p.rm, p.ref, p.name, (i % 4) + 1, 8000 - i * 400, JSON.stringify(['Slab: can earn more on a higher balance', 'Has been quiet for 6 days']), `Namaste ${p.name.split(' ')[0]} ji, how is the week going?`, i < 5 ? 'done' : 'open', now);
    }

    // ---- a finished Login Day (history only) and one change waiting for a decision ----
    const ldId = uid();
    const ldCampaign = `ld-${ldId}`;
    db.prepare("INSERT INTO campaign (id, business_id, name, circle, dates, channels, status, note, created_by, created_at, activated_at, kind) VALUES (?, ?, 'Login Day - Demo North', 'Demo North', ?, '[\"ai_call\"]', 'done', 'Made from a Login Day', 'demo', ?, ?, 'login_day')").run(ldCampaign, BUSINESS_ID, JSON.stringify([istDate(now - 2 * DAY)]), now - 2 * DAY, now - 2 * DAY);
    db.prepare("INSERT INTO campaign_day (id, campaign_id, date, call_status, call_text, login_date, call_created_by, call_created_at, call_updated_at) VALUES (?, ?, ?, 'done', 'PMJJBY aur PMSBY', ?, 'demo', ?, ?)").run(ldId, ldCampaign, istDate(now - 2 * DAY), istDate(now - 2 * DAY), now - 2 * DAY, now - 2 * DAY);
    const insCall = db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, branch_name, scheme_name, call_id, status, batch_id, planned_at, handed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'PMJJBY aur PMSBY', ?, 'queued', 'demo-batch', ?, ?)");
    for (const [i, p] of partners.filter((_, i) => i % 2 === 0).slice(0, 10).entries()) {
      insCall.run(uid(), ldId, BUSINESS_ID, p.id, p.ref, p.name, `Demo Branch ${1 + (i % 6)}`, `LD-DEMO-${String(i + 1).padStart(4, '0')}`, now - 2 * DAY, now - 2 * DAY + i * 60e3);
    }
    const sessionId = uid();
    db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES (?, ?, 'Plan the next login day', 'demo', ?, ?)").run(sessionId, BUSINESS_ID, now, now);
    db.prepare("INSERT INTO workspace_message (id, session_id, role, user_id, text, created_at) VALUES (?, ?, 'assistant', NULL, ?, ?)").run(uid(), sessionId, 'Demo South has its login day on Friday. I prepared the call list; approve it to start the calls.', now);
    db.prepare("INSERT INTO workspace_proposal (id, session_id, action, args, summary, status, created_at) VALUES (?, ?, 'start_login_day', ?, ?, 'pending', ?)")
      .run(uid(), sessionId, JSON.stringify({ business_id: BUSINESS_ID, circle: 'Demo South', login_date: istDate(now + 3 * DAY), scheme_text: 'PMJJBY aur PMSBY' }), 'Phone the CSPs of Demo South about their login day (Friday)', now);

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  activity.record(db, actor, { businessId: BUSINESS_ID, action: 'demo.seed', summary: 'Created or refreshed the sample business' }, now);
  return { businessId: BUSINESS_ID, name: 'Demo Network (sample data)', partners: 36 };
}

module.exports = { seedDemo, BUSINESS_ID };
