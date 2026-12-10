'use strict';

// The language model's judgement on top of the commission estimate. The estimate is arithmetic on the posted commission and the daily numbers; it cannot know that a bank strike is
// announced for next week or that a flood has closed a district. Once a day the Claude CLI (the same one the Area watch uses, with web search) is given the number and the month, and
// asked what real events NOT already in the numbers would move the rest of the month, and by how much. What comes back is kept only if it is bounded and sourced:
//   - the total adjustment is clamped to +/-3%
//   - every event must name a web address as its source and a plain effect; an adjustment with no sourced event behind it is dropped
//   - it is kept APART from the deterministic estimate (shown beside it, never mixed in), and a month that is over gets no overlay: its transactions are already counted.

const MAX_PCT = 3;

function promptFor({ month, today, estimateInr, daysLeft, states }) {
  return `Today is ${today} (India). TARA estimates the commission SBI will pay its kiosk (CSP) network for ${month} at about Rs ${Math.round(estimateInr).toLocaleString('en-IN')}, with ${daysLeft} days of the month remaining. The estimate already counts the weekday pattern, festivals and holidays on the calendar, and the pace so far. The CSPs work in: ${states.join(', ')}.
Search the web for REAL events in the remaining days that the estimate cannot know about and that would change how many transactions the CSPs do or what SBI pays: an SBI or industry bank strike, SBI system downtime, floods, storms or curfews in those states, a change in SBI commission or scheme rules, a new campaign.
Answer with ONLY this JSON:
{"adjust_pct": <number between -${MAX_PCT} and ${MAX_PCT}, 0 if nothing matters>, "summary": "one plain sentence", "events": [{"what": "the event", "effect": "how it moves transactions or commission, in plain words", "source_url": "https://..."}]}
Rules: an event counts only if you found a specific article or circular and give its address. Do not guess. If nothing real was found, answer {"adjust_pct":0,"summary":"No event found that the estimate does not already count.","events":[]}.`;
}

/** keep only what passes: returns null when the text is not the expected shape */
function clean(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let raw;
  try { raw = JSON.parse(m[0]); } catch { return null; }
  const events = (Array.isArray(raw.events) ? raw.events : [])
    .filter((e) => e && String(e.what || '').trim().length >= 5 && String(e.effect || '').trim().length >= 5 && /^https?:\/\/\S+$/.test(String(e.source_url || '')))
    .slice(0, 6)
    .map((e) => ({ what: String(e.what).trim().slice(0, 200), effect: String(e.effect).trim().slice(0, 240), source_url: String(e.source_url).slice(0, 500) }));
  let pct = Number(raw.adjust_pct);
  if (!Number.isFinite(pct) || events.length === 0) pct = 0;
  pct = Math.round(Math.max(-MAX_PCT, Math.min(MAX_PCT, pct)) * 10) / 10;
  const summary = events.length === 0 ? 'No event found that the estimate does not already count.' : String(raw.summary || '').trim().slice(0, 300) || 'Events found that the estimate does not count.';
  return { adjust_pct: pct, summary, events };
}

/** one month: asks, cleans, stores. Resolves to the stored overlay, or null when nothing usable came back. */
async function refreshMonth(db, { businessId, month, today, estimateInr, daysLeft, states, runClaude, nowMs = Date.now() }) {
  if (!(daysLeft > 0) || !estimateInr) return null; // a month that is over is already counted
  const out = clean(await runClaude(promptFor({ month, today, estimateInr, daysLeft, states })));
  if (!out) return null;
  db.prepare(`INSERT INTO forecast_overlay (business_id, month, adjust_pct, summary, events, created_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (business_id, month) DO UPDATE SET adjust_pct = excluded.adjust_pct, summary = excluded.summary, events = excluded.events, created_at = excluded.created_at`)
    .run(businessId, month, out.adjust_pct, out.summary, JSON.stringify(out.events), nowMs);
  return out;
}

/** the months still running, from the forecast tables, then one refresh each */
async function refresh(db, { businessId, nowMs = Date.now(), runClaude }) {
  if (!runClaude) return [];
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  const states = db.prepare("SELECT DISTINCT state FROM area_place WHERE business_id = ? AND state <> ''").all(businessId).map((r) => r.state);
  const done = [];
  const running = require('./runner').overview(db, { businessId, nowMs, source: () => ({ sourceDb: null }) }).months.filter((x) => x.status === 'running');
  for (const m of running) {
    try {
      const o = await refreshMonth(db, { businessId, month: m.month, today, estimateInr: m.projected_inr, daysLeft: m.days_in_month - m.days_elapsed, states: states.length ? states : ['India'], runClaude, nowMs });
      if (o) done.push({ month: m.month, ...o });
    } catch { /* the CLI was unreachable or too slow: yesterday's overlay stays */ }
  }
  return done;
}

module.exports = { refresh, refreshMonth, clean, promptFor, MAX_PCT };
