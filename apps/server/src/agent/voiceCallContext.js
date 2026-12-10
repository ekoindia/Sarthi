'use strict';

// Per explicit user request 2026-09-23: the user's own AI voice-calling
// platform needs to answer a real partner's questions mid-call, using that
// partner's real data — but scoped narrowly, not given open access to
// TARA's database. See db/migrations/0045 for the full reasoning.
//
// The flow:
//   1. A TARA operator (or an automated trigger) calls issueVoiceCallToken
//      for one specific, real, already-acknowledged Nudge that's about to
//      be called. Returns a random opaque token, expiring in 30 minutes —
//      enough for one real call attempt, not a standing credential.
//   2. The calling platform passes that token back to TARA (a single GET,
//      no session/login) at call time. getVoiceCallContext resolves it to
//      exactly that one partner's real Data Block — the same fields
//      documented in the AI Voice Call Prompt this session already wrote —
//      and nothing else is reachable through it: no other nudge_id, no
//      other partner, no broader query capability.
// A token is NOT single-use (a live call may legitimately re-check it, or
// retry once) but it is always short-lived and always scoped to one nudge.

const crypto = require('node:crypto');
const { pickShape, fmtAmount, daysUntil, parseSlabRationale } = require('../jobs/nudgeSender/emailTemplate');

const TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes — one real call attempt's worth

function fmtDateEn(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

// issueVoiceCallToken(db, { businessId, nudgeId, actorId }) -> { token, expires_at }
// Throws if the Nudge doesn't exist or belongs to a different business —
// never silently issues a token for the wrong scope.
function issueVoiceCallToken(db, { businessId, nudgeId, actorId }) {
  const nudge = db.prepare('SELECT id, business_id, micro_entrepreneur_id FROM nudge WHERE id = ?').get(nudgeId);
  if (!nudge) {
    const err = new Error('No such nudge.');
    err.statusCode = 404;
    err.code = 'not_found';
    throw err;
  }
  if (nudge.business_id !== businessId) {
    const err = new Error('This nudge is outside your business scope.');
    err.statusCode = 403;
    err.code = 'forbidden';
    throw err;
  }

  const token = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  db.prepare(
    `INSERT INTO voice_call_token (token, business_id, nudge_id, micro_entrepreneur_id, expires_at, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(token, businessId, nudge.id, nudge.micro_entrepreneur_id, expiresAt, now, actorId);

  return { token, expires_at: new Date(expiresAt).toISOString() };
}

// Builds the real, structured Data Block for one Nudge — same fields the
// AI Voice Call Prompt document already specifies. Only includes a field
// when it's genuinely populated for this Nudge's shape (an absent field is
// left out entirely, never a guessed/false value — matches the prompt's
// own "absent ≠ zero" rule).
function buildDataBlock({ me, goal, product, nudge, focusPlan }) {
  const shape = pickShape({ goal, product, focusPlan });
  const productName = (product && product.name) || goal.title;
  const gap = Math.max(0, Number(goal.target_value || 0) - Number(goal.progress_value || 0));
  const daysLeft = daysUntil(goal.current_period_end);

  const block = {
    name: me.full_name,
    partner_code: me.external_ref,
    product: productName,
    progress: `${fmtAmount(goal.progress_value, goal.unit)}/${fmtAmount(goal.target_value, goal.unit)}`,
    percent: Math.round(Number(goal.progress_pct || 0)),
    pace_status: goal.pace_status,
    reason: nudge.why,
    suggested_action: nudge.cta,
  };
  if (gap > 0) block.gap = fmtAmount(gap, goal.unit);
  if (goal.current_period_end) block.deadline = fmtDateEn(goal.current_period_end);
  if (daysLeft !== null) block.days_left = daysLeft;

  if (shape === 'slab_incentive' && focusPlan) {
    const { amount, tier } = parseSlabRationale(focusPlan.rationale);
    if (amount) block.bonus_amount = amount;
    if (tier) block.bonus_tier = tier;
  }

  return block;
}

// getVoiceCallContext(db, token) -> Data Block, or null if the token is
// unknown/expired. Never returns a partial result for an invalid token —
// no fallback, no default partner.
function getVoiceCallContext(db, token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM voice_call_token WHERE token = ?').get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) return null;

  const nudge = db.prepare('SELECT * FROM nudge WHERE id = ?').get(row.nudge_id);
  if (!nudge) return null;
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(nudge.goal_id);
  if (!me || !goal) return null;
  const product = db.prepare('SELECT * FROM product_activity WHERE id = ?').get(goal.product_activity_id);
  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(me.id);

  return buildDataBlock({ me, goal, product, nudge, focusPlan });
}

module.exports = { issueVoiceCallToken, getVoiceCallContext, buildDataBlock, TOKEN_TTL_MS };
