'use strict';

// Turns a product sub-agent's raw reply into a bounded, validated
// evaluation — this is what actually keeps an unreviewed, autonomous write
// safe: whatever the model says, a recommendation can only ever be one of
// two directive types (both already deterministically parsed downstream by
// domain/feedback.js — priority_change swings a bias by ±1 from keyword
// matching, tone is just appended text), with a hard length cap on the free
// text so a single evaluation can't inject anything long or structural. An
// unparseable or invalid reply is never applied — it just means "no
// evaluation this run" (the runner isolates and audits, never throws).

const ALLOWED_DIRECTIVE_TYPES = ['priority_change', 'tone'];
const ALLOWED_SEVERITIES = ['low', 'medium', 'high'];
const MAX_TEXT_LENGTH = 240;

function stripFence(text) {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  return fence ? fence[1] : text;
}

function validRecommendation(rec) {
  if (rec === null) return null;
  if (!rec || typeof rec !== 'object') return undefined; // malformed, caller rejects the whole evaluation
  const directiveType = rec.directive_type;
  const instruction = typeof rec.instruction === 'string' ? rec.instruction.trim() : '';
  const rationale = typeof rec.rationale === 'string' ? rec.rationale.trim() : '';
  if (!ALLOWED_DIRECTIVE_TYPES.includes(directiveType)) return undefined;
  if (!instruction || instruction.length > MAX_TEXT_LENGTH) return undefined;
  if (rationale.length > MAX_TEXT_LENGTH) return undefined;
  return { directive_type: directiveType, instruction, rationale };
}

// Returns a sanitized { assessment, severity, recommendation } object, or
// null if the reply is too malformed to trust at all.
function parseProductEvaluation(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(stripFence(String(rawText || '')).trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const assessment = typeof parsed.assessment === 'string' ? parsed.assessment.trim() : '';
  const severity = ALLOWED_SEVERITIES.includes(parsed.severity) ? parsed.severity : null;
  if (!assessment || assessment.length > MAX_TEXT_LENGTH || !severity) return null;

  const recommendation = validRecommendation(parsed.recommendation ?? null);
  if (recommendation === undefined) return null; // present but malformed — reject the whole evaluation

  // the scenario the review named and the evidence it rests on, when it gave them: short, bounded text and nothing structural
  const scenario = typeof parsed.scenario === 'string' && /^[a-z_]{2,40}$/.test(parsed.scenario) ? parsed.scenario : null;
  const evidence = Array.isArray(parsed.evidence) ? parsed.evidence.filter((e) => typeof e === 'string' && e.trim()).slice(0, 4).map((e) => e.trim().slice(0, 120)) : [];
  const also = Array.isArray(parsed.also) ? parsed.also.filter((a) => typeof a === 'string' && /^[a-z_]{2,40}$/.test(a)).slice(0, 3) : [];
  return { assessment, severity, recommendation, scenario, evidence, also };
}

module.exports = { parseProductEvaluation, ALLOWED_DIRECTIVE_TYPES, ALLOWED_SEVERITIES, MAX_TEXT_LENGTH };
