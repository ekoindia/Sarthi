'use strict';

// Hard guardrails the agent cannot reason around (planning-spec §4): frequency caps,
// quiet hours, and the send-window computation. Consent/channel guardrails live in
// channels.js; these are the time/fatigue ones plus the send-window clamp used by both
// the pre-model gate (Ring A) and the post-model re-application (Ring B).

// Resolve the effective per-ME frequency cap: Business override, else platform default.
function resolveFrequencyCap(business, cfg) {
  const b = business && business.nudge_frequency_cap;
  if (b != null && Number.isFinite(Number(b))) return Number(b);
  return cfg.guardrails.platformFrequencyCap;
}

function hhmmToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
}
function minutesToHhmm(mins) {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Parse the ME's quiet_hours JSON ({start,end,tz}); fall back to the platform default
// window in the Business timezone (planning-spec §4.2).
function resolveQuietHours(me, business, cfg) {
  let qh = me && me.quiet_hours;
  if (typeof qh === 'string' && qh.trim()) {
    try {
      qh = JSON.parse(qh);
    } catch {
      qh = null;
    }
  }
  const tz = (qh && qh.tz) || (business && business.default_timezone) || 'Asia/Kolkata';
  if (qh && qh.start && qh.end) return { start: qh.start, end: qh.end, tz };
  return { start: cfg.guardrails.quietHoursDefault.start, end: cfg.guardrails.quietHoursDefault.end, tz };
}

// Is minute-of-day `t` inside the quiet window [start,end)? Handles overnight windows
// (e.g. 20:00→09:00) which wrap past midnight.
function inQuiet(tMin, startMin, endMin) {
  if (startMin === endMin) return true; // degenerate: quiet all day
  if (startMin < endMin) return tMin >= startMin && tMin < endMin;
  return tMin >= startMin || tMin < endMin; // overnight wrap
}

// Compute today's viable send window: the business daytime window minus the ME's quiet
// hours. Returns { earliest, latest, tz } or null if no viable minute exists today
// (→ the gate parks with quiet_hours). Also used by Ring B to clamp a model's proposal.
function computeSendWindow(me, business, cfg) {
  const qh = resolveQuietHours(me, business, cfg);
  const dayStart = hhmmToMinutes(cfg.guardrails.sendDayWindow.start);
  const dayEnd = hhmmToMinutes(cfg.guardrails.sendDayWindow.end);
  const qStart = hhmmToMinutes(qh.start);
  const qEnd = hhmmToMinutes(qh.end);

  // Walk the business window in 30-min steps, keep the contiguous viable span.
  let earliest = null;
  let latest = null;
  for (let t = dayStart; t <= dayEnd; t += 30) {
    if (!inQuiet(t, qStart, qEnd)) {
      if (earliest === null) earliest = t;
      latest = t;
    }
  }
  if (earliest === null) return null;
  return { earliest: minutesToHhmm(earliest), latest: minutesToHhmm(latest), tz: qh.tz };
}

// Clamp a model-proposed send window into the viable window (Ring B, §6.2). The model's
// value is a hint, never authority — we intersect it with the computed viable span.
function clampSendWindow(proposed, viable) {
  if (!viable) return null;
  if (!proposed || !proposed.earliest || !proposed.latest) return viable;
  const pE = hhmmToMinutes(proposed.earliest);
  const pL = hhmmToMinutes(proposed.latest);
  const vE = hhmmToMinutes(viable.earliest);
  const vL = hhmmToMinutes(viable.latest);
  const e = Math.max(pE, vE);
  const l = Math.min(pL, vL);
  if (e > l) return viable; // no overlap → fall back to the viable span
  return { earliest: minutesToHhmm(e), latest: minutesToHhmm(l), tz: viable.tz };
}

module.exports = {
  resolveFrequencyCap,
  resolveQuietHours,
  computeSendWindow,
  clampSendWindow,
  inQuiet,
  hhmmToMinutes,
  minutesToHhmm,
};
