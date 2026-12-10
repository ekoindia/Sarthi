'use strict';

// Rate limiting for the HTTP API. One in-process token bucket per (rule, caller). Callers are the signed-in user when
// there is one, otherwise the client address. The server is single-threaded and its database calls block, so one noisy
// client (or a screen that polls too fast) can starve everyone else — this keeps any one caller to a fair share.
//
// Rules (first match wins), all overridable by env:
//   login      POST /api/v1/login                 10 per minute per address        (stops password guessing, too)
//   workspace  POST /api/v1/workspace/.../messages 12 per 10 minutes per user       (each one starts an AI run)
//   heavy      the slow report endpoints          20 per minute per caller
//   api        everything else under /api/        300 per minute per caller
// /api/health is never limited. Static files are not under /api/ and are not limited here.

const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

function rules() {
  return [
    { name: 'login', match: (m, p) => m === 'POST' && p === '/api/v1/login', limit: num('RATE_LIMIT_LOGIN_PER_MIN', 10), windowMs: 60_000, by: 'ip' },
    { name: 'voxbot', match: (m, p) => p === '/api/v1/voxbot/lookup', limit: num('RATE_LIMIT_VOXBOT_PER_MIN', 120), windowMs: 60_000, by: 'ip' },
    { name: 'join', match: (m, p) => m === 'GET' && p === '/api/v1/workspace/join', limit: num('RATE_LIMIT_JOIN_PER_MIN', 20), windowMs: 60_000, by: 'ip' },
    { name: 'workspace', match: (m, p) => m === 'POST' && /^\/api\/v1\/workspace\/sessions\/[^/]+\/messages$/.test(p), limit: num('RATE_LIMIT_WORKSPACE_PER_10MIN', 12), windowMs: 600_000, by: 'user' },
    { name: 'heavy', match: (m, p) => m === 'GET' && /^\/api\/v1\/(dashboard|agent\/(feed|eval|map|pipeline|journey)|rm-plan|growth|commission|opportunit)/.test(p), limit: num('RATE_LIMIT_HEAVY_PER_MIN', 60), windowMs: 60_000, by: 'user' },
    { name: 'api', match: (m, p) => p.startsWith('/api/') && p !== '/api/health', limit: num('RATE_LIMIT_API_PER_MIN', 300), windowMs: 60_000, by: 'user' },
  ];
}

function createRateLimiter({ now = Date.now, ruleSet = rules() } = {}) {
  const buckets = new Map(); // key -> { tokens, at }
  let lastSweep = now();

  function take(rule, caller) {
    const key = `${rule.name}|${caller}`;
    const t = now();
    const perMs = rule.limit / rule.windowMs;
    let b = buckets.get(key);
    if (!b) b = { tokens: rule.limit, at: t };
    b.tokens = Math.min(rule.limit, b.tokens + (t - b.at) * perMs);
    b.at = t;
    let ok = false;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      ok = true;
    }
    buckets.set(key, b);
    return { ok, retryAfterSec: ok ? 0 : Math.max(1, Math.ceil((1 - b.tokens) / perMs / 1000)) };
  }

  function sweep() {
    const t = now();
    if (t - lastSweep < 60_000) return;
    lastSweep = t;
    for (const [k, b] of buckets) if (t - b.at > 15 * 60_000) buckets.delete(k);
  }

  // check(req) -> { ok, rule, retryAfterSec }
  function check(req) {
    sweep();
    const url = String(req.url || '');
    const p = url.split('?')[0];
    const rule = ruleSet.find((r) => r.match(req.method, p));
    if (!rule) return { ok: true };
    const ip = (req.headers && (req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || (req.socket && req.socket.remoteAddress) || 'unknown';
    const caller = rule.by === 'user' && req.auth && req.auth.userId ? `u:${req.auth.userId}` : `ip:${ip}`;
    const r = take(rule, caller);
    return { ok: r.ok, rule: rule.name, retryAfterSec: r.retryAfterSec };
  }

  return { check, size: () => buckets.size };
}

module.exports = { createRateLimiter, rules };
