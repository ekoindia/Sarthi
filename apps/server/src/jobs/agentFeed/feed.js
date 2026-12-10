'use strict';

// Feed agent — the operator feeds the agent one message and chooses the CSPs it is for.
// Hierarchy for choosing: RM -> that RM's CSPs (same rm_name the RM plan uses). Delivery rides the
// existing WhatsApp hand-off: queued targets are appended to the export as shape 'feed' (once each).

const crypto = require('node:crypto');

const MAX_MESSAGE = 900;
const NO_RM = 'No RM assigned';

const ME_SQL = `SELECT id, external_ref, full_name, phone_e164, COALESCE(NULLIF(trim(rm_name), ''), '${NO_RM}') AS rm
                  FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'`;

function hierarchy(db, businessId) {
  // The tree is built from the hierarchy tables (org_node / csp_org); the old branch master only fills what they do not have.
  const rows = db
    .prepare(
      `SELECT m.id, m.external_ref, m.full_name, m.phone_e164, COALESCE(NULLIF(trim(m.rm_name), ''), '${NO_RM}') AS rm,
              COALESCE(CASE WHEN br.id IS NOT NULL THEN br.name END, b.branch_name) AS branch_name,
              COALESCE(br.key, b.branch_code) AS branch_code,
              COALESCE(CASE WHEN r.status = 'unknown' THEN NULL ELSE r.name END, b.rbo) AS rbo,
              COALESCE(c.name, b.lho) AS lho, ao.name AS ao, dc.name AS dc
         FROM micro_entrepreneur m
         LEFT JOIN csp_branch b ON b.external_ref = m.external_ref
         LEFT JOIN csp_org o ON o.business_id = m.business_id AND o.csp_code = m.external_ref
         LEFT JOIN org_node c ON c.id = o.circle_id
         LEFT JOIN org_node r ON r.id = o.rbo_id
         LEFT JOIN org_node br ON br.id = o.branch_id
         LEFT JOIN org_node ao ON ao.id = o.ao_id
         LEFT JOIN org_node dc ON dc.id = o.dc_id
        WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active' ORDER BY rm, m.full_name`
    )
    .all(businessId);
  const byRm = new Map();
  for (const r of rows) {
    if (!byRm.has(r.rm)) byRm.set(r.rm, []);
    byRm.get(r.rm).push({ id: r.id, code: r.external_ref, name: r.full_name, has_phone: Boolean(r.phone_e164), rm: r.rm, branch: r.branch_name ? String(r.branch_name).replace(/ \(\d+\)$/, '') : null, branch_code: r.branch_code ? String(r.branch_code) : null, rbo: r.rbo || null, lho: r.lho || null, ao: r.ao || null, dc: r.dc || null });
  }
  return { rms: [...byRm].map(([rm, csps]) => ({ rm, csp_count: csps.length, csps })) };
}

function createFeed(db, { businessId, message, meIds, rms = [], actor = null, nowMs = Date.now() }) {
  const text = String(message || '').trim();
  if (!text) return { error: 'Write the message to feed.' };
  if (text.length > MAX_MESSAGE) return { error: `Message is too long (${text.length}/${MAX_MESSAGE}).` };
  const ids = new Set(Array.isArray(meIds) ? meIds.map(String) : []);
  const rmSet = new Set((rms || []).map(String));
  const mes = db
    .prepare(ME_SQL)
    .all(businessId)
    .filter((m) => ids.has(m.id) || rmSet.has(m.rm));
  if (!mes.length) return { error: 'Pick at least one CSP (or a whole RM).' };
  const id = crypto.randomUUID();
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO agent_feed (id, business_id, message, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, businessId, text, actor, nowMs);
    const ins = db.prepare('INSERT INTO agent_feed_target (feed_id, micro_entrepreneur_id, external_ref, csp_name, rm_name, phone, status) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const m of mes) ins.run(id, m.id, m.external_ref, m.full_name, m.rm, m.phone_e164 || null, m.phone_e164 ? 'queued' : 'no_phone');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  // write down the journey of this feed for every CSP it reaches (never allowed to break the feed itself)
  try {
    const hops = require('../../org/feedHops');
    hops.recordFeedHops(db, { businessId, feedId: id, targets: mes.map((m) => ({ code: m.external_ref, name: m.full_name })), rms: [...rmSet], operator: actor, nowMs });
    for (const m of mes) if (!m.phone_e164) hops.recordHop(db, { businessId, feedId: id, cspCode: m.external_ref, event: 'blocked', detail: 'No phone number on file', nowMs });
  } catch { /* the hops are a record, not part of sending */ }
  return { id, targets: mes.length, queued: mes.filter((m) => m.phone_e164).length, no_phone: mes.filter((m) => !m.phone_e164).length };
}

function listFeeds(db, businessId, limit = 20) {
  const feeds = db.prepare('SELECT id, message, created_by, created_at FROM agent_feed WHERE business_id = ? ORDER BY created_at DESC LIMIT ?').all(businessId, limit);
  const cnt = db.prepare('SELECT status, COUNT(*) AS n FROM agent_feed_target WHERE feed_id = ? GROUP BY status');
  return feeds.map((f) => {
    const c = Object.fromEntries(cnt.all(f.id).map((r) => [r.status, r.n]));
    return { ...f, queued: c.queued || 0, handed_off: c.handed_off || 0, no_phone: c.no_phone || 0 };
  });
}

// Claims every queued target of this business (each exactly once) and returns export rows.
function claimFeedRows(db, businessId, nowMs = Date.now()) {
  const pending = db
    .prepare(
      `SELECT t.feed_id, t.micro_entrepreneur_id AS me_id, t.external_ref, t.csp_name, t.phone, f.message, f.business_id
         FROM agent_feed_target t JOIN agent_feed f ON f.id = t.feed_id
        WHERE f.business_id = ? AND t.status = 'queued' AND t.phone IS NOT NULL ORDER BY f.created_at`
    )
    .all(businessId);
  const claim = db.prepare("UPDATE agent_feed_target SET status = 'handed_off', handed_off_at = ? WHERE feed_id = ? AND micro_entrepreneur_id = ? AND status = 'queued'");
  const rows = [];
  for (const p of pending) {
    if (claim.run(nowMs, p.feed_id, p.me_id).changes !== 1) continue;
    rows.push({ nudge_id: null, name: p.csp_name, phone: p.phone, message: p.message, shape: 'feed', meta: null });
    try { require('../../org/feedHops').recordHop(db, { businessId: p.business_id, feedId: p.feed_id, cspCode: p.external_ref, event: 'sent', detail: 'Handed to the WhatsApp sender, exactly as written', nowMs }); } catch { /* a record only */ }
  }
  return rows;
}

module.exports = { hierarchy, createFeed, listFeeds, claimFeedRows, MAX_MESSAGE };
