'use strict';

// Ring C — the factuality & tone validator (agent-engine-architecture.md §6.3). Framed
// as a CLASSIFIER, not a rewriter: it answers yes/no + the first violation, which the
// harness turns into at most one repair turn. The default is a fast local check (no
// model); the Anthropic Haiku variant is the documented swap. Because the local composer
// only ever writes numbers from the fact block, this pass is a genuine guard against a
// (future) LLM composer hallucinating — not a rubber stamp.

// Numbers/dates the `why` is allowed to cite = exactly the T1 facts. This includes the
// trend block's derived-but-real figures (days since last progress, the last delta), which
// the composer surfaces verbatim in the "why" (e.g. "flat for 3 day(s)") — they trace to
// real ProgressEvent data just like the headline numbers, so omitting them would reject
// the composer's own factual output (planning-spec §6 #1).
function allowedFacts(facts) {
  const trend = facts.trend || {};
  const numbers = new Set(
    [
      facts.progress_value,
      facts.target_value,
      Math.abs(facts.gap_to_target),
      facts.progress_pct,
      facts.real_target_value,
      facts.real_gap_to_target != null ? Math.abs(facts.real_gap_to_target) : null,
      facts.real_progress_pct,
      facts.days_remaining,
      facts.event_count,
      trend.days_since_last_event,
      trend.last_delta,
    ]
      .filter((n) => n != null)
      .map((n) => String(Math.abs(Math.round(Number(n)))))
  );
  const dateStrs = new Set(
    [facts.current_period_start, facts.current_period_end, facts.last_event_on, facts.period_key].filter(Boolean)
  );
  return { numbers, dateStrs };
}

function checkFactuality(why, facts) {
  const { numbers, dateStrs } = allowedFacts(facts);
  let text = String(why || '');

  // 1. Every date-like token must be an allowed fact date.
  const dateTokens = text.match(/\d{4}-\d{2}(?:-\d{2})?/g) || [];
  for (const d of dateTokens) {
    if (!dateStrs.has(d)) {
      return { ok: false, violation: `why cites date '${d}' not present in the fact block` };
    }
  }
  // Strip dates so their digits don't leak into the number scan.
  text = text.replace(/\d{4}-\d{2}(?:-\d{2})?/g, ' ');
  // 2. Every remaining number (commas removed) must be an allowed fact number.
  const numberTokens = text.replace(/,/g, '').match(/\d+/g) || [];
  for (const nRaw of numberTokens) {
    const n = String(Number(nRaw)); // normalize leading zeros
    if (!numbers.has(n)) {
      return { ok: false, violation: `why cites number '${nRaw}' not present in the fact block` };
    }
  }
  return { ok: true };
}

// Guaranteed-return language, coercion, or shame framing (planning-spec §4.4).
const BANNED_TONE = [
  /guarantee[ds]?\b/i,
  /assured\s+returns?/i,
  /\b100%\s+(profit|returns?|guaranteed)/i,
  /\bdefinitely\s+earn/i,
  /\bor\s+else\b/i,
  /\byou\s+(failed|are lazy|are careless)\b/i,
  /\bpenalty\b/i,
  /\bpunish/i,
];
function checkTone(text) {
  for (const re of BANNED_TONE) {
    const m = re.exec(String(text || ''));
    if (m) return { ok: false, violation: `copy contains disallowed framing: "${m[0]}"` };
  }
  return { ok: true };
}

// Language: confirm a well-formed BCP-47-ish tag is present. Script-level detection is
// only meaningful for LLM-authored copy (the local composer emits English tagged with the
// ME's language); the Anthropic validator variant does the script check.
function checkLanguage(language) {
  if (typeof language !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)) {
    return { ok: false, violation: `language tag '${language}' is not a valid BCP-47 tag` };
  }
  return { ok: true };
}

// Validate a composed nudge against its fact block. Returns { ok, verdict, violation }.
function validateNudge(nudge, facts) {
  const fact = checkFactuality(nudge.why, facts);
  if (!fact.ok) return { ok: false, verdict: 'factuality_failed', violation: fact.violation };

  const toneWhy = checkTone(nudge.why);
  if (!toneWhy.ok) return { ok: false, verdict: 'tone_failed', violation: toneWhy.violation };
  const toneWhat = checkTone(nudge.what);
  if (!toneWhat.ok) return { ok: false, verdict: 'tone_failed', violation: toneWhat.violation };
  const toneCta = checkTone(nudge.cta);
  if (!toneCta.ok) return { ok: false, verdict: 'tone_failed', violation: toneCta.violation };

  const lang = checkLanguage(nudge.language);
  if (!lang.ok) return { ok: false, verdict: 'language_failed', violation: lang.violation };

  return { ok: true, verdict: 'passed' };
}

// Ring C, ADVISORY (Feature 2, ARCH-CHANGE §4). A citation-consistency check: every signal
// cited on the plan must correspond to a real signal available in the bundle's <context>
// tier. This is deliberately ADVISORY — it returns warnings, never a hard violation, so it
// can NEVER block an otherwise-valid plan (no new false-negative). It exists to catch a
// (future) LLM composer inventing a citation that has no backing fact; the deterministic
// composer + code-built citations satisfy it by construction.
//   citations: EvidenceChip[]  (grounded_in, or a single cited_signal wrapped in an array)
//   context:   the bundle.context T4 tier (evidence.buildContextTier output)
function checkCitations(citations, context) {
  const warnings = [];
  if (!Array.isArray(citations) || citations.length === 0) return { ok: true, warnings };
  const available = availableSignals(context);
  for (const c of citations) {
    if (!c || !c.signal) continue;
    if (!available.has(c.signal)) {
      warnings.push(`cited signal '${c.signal}' is not present in the partner's context tier`);
    }
  }
  return { ok: warnings.length === 0, warnings };
}

// Which of the 8 EvidenceSignal values the context tier can actually back (API-CONTRACT §1.2).
function availableSignals(context) {
  const s = new Set();
  if (!context) return s;
  if (context.trend || context.performance_trend_label) s.add('performance_trend');
  if (context.progress_pct != null || context.pace_status) s.add('pace_vs_target');
  if (context.geo_state || context.geo_city) s.add('location');
  if (context.tier) s.add('tier');
  if (context.tenure_start) s.add('tenure');
  if (context.awards || context.latest_achievement_summary) s.add('award');
  return s;
}

module.exports = { validateNudge, checkFactuality, checkTone, checkLanguage, checkCitations };
