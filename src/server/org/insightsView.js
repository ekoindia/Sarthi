'use strict';

const { SCENARIOS, diagnose } = require('../agent/insights/scenarios');
const { buildCspHistorySummary } = require('../agent/insights/analyzer');
const { makeYielder } = require('../agent/yield');

// What the Insights agent found today, across every CSP: each scenario with how many CSP-schemes are in it, what it means and what it asks for, and, for one scenario, the CSPs
// in it with the evidence each was judged on. Read from what the review itself wrote (agent_insight_knowledge), the latest diagnosis of each CSP's each scheme.

const WORDS = { raise: 'Pushes it', lower: 'Steps back', none: 'Needs a person' };

const FRESH_MS = 36 * 3600e3;      // a finding written by the daily review is current for a day and a half
const PREVIEW_CACHE_MS = 20 * 60e3;
const previews = new Map();

/**
 * Before the daily review has written anything (the first day), or when it has not run for a day and a half, the same findings are worked out now, read-only, from the same facts
 * and the same rules, so the page is never empty and never wrong. It says it is a preview: nothing here has been applied to any plan.
 */
async function previewRows(db, businessId, nowMs) {
  const hit = previews.get(businessId);
  if (hit && nowMs - hit.at < PREVIEW_CACHE_MS) return hit.rows;
  const pause = makeYielder({ sliceMs: 40, pauseMs: 10 });
  const cache = new Map();
  const rows = [];
  const mes = db.prepare("SELECT id, external_ref, full_name FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL").all(businessId);
  for (const m of mes) {
    await pause();
    let summary;
    try { summary = buildCspHistorySummary(db, businessId, m.id, { nowMs, cache }); } catch { continue; }
    if (!summary.facts) continue;
    for (const p of summary.products) {
      const d = diagnose(summary.facts, p);
      if (!d) continue;
      rows.push({ id: `${m.id}|${p.product_activity_id}`, me: m.id, pa: p.product_activity_id, scenario: d.scenario, severity: d.severity, assessment: d.assessment, evidence: JSON.stringify(d.evidence), also_json: d.also.length ? JSON.stringify(d.also) : null, rec: d.recommendation ? d.recommendation.instruction : null, rec_type: d.recommendation ? d.recommendation.directive_type : null, created_at: nowMs, code: m.external_ref, name: m.full_name, product: p.name });
    }
  }
  previews.set(businessId, { at: nowMs, rows });
  return rows;
}

const SEV_RANK = { high: 0, medium: 1, low: 2 };
async function rowsFor(db, businessId, { scenario = null, limit = 40, nowMs = Date.now() } = {}) {
  const stored = latestRows(db, businessId);
  const newest = stored.reduce((a, r) => Math.max(a, r.created_at), 0);
  const fresh = stored.length > 0 && nowMs - newest < FRESH_MS;
  const all = fresh ? stored : await previewRows(db, businessId, nowMs);
  const picked = scenario ? all.filter((r) => r.scenario === scenario).sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]).slice(0, limit) : all;
  return { rows: picked, preview: !fresh };
}

function latestRows(db, businessId, { scenario = null, limit = 40 } = {}) {
  return db.prepare(`SELECT k.id, k.micro_entrepreneur_id AS me, k.product_activity_id AS pa, k.scenario, k.severity, k.assessment, k.evidence, k.also_json, k.recommendation_instruction AS rec,
                            k.recommendation_directive_type AS rec_type, k.created_at, m.external_ref AS code, m.full_name AS name, p.name AS product
                       FROM agent_insight_knowledge k
                       JOIN micro_entrepreneur m ON m.id = k.micro_entrepreneur_id
                       JOIN product_activity p ON p.id = k.product_activity_id
                      WHERE k.business_id = ? AND k.scenario IS NOT NULL ${scenario ? 'AND k.scenario = ?' : ''}
                        AND k.created_at = (SELECT MAX(k2.created_at) FROM agent_insight_knowledge k2 WHERE k2.micro_entrepreneur_id = k.micro_entrepreneur_id AND k2.product_activity_id = k.product_activity_id)
                      ORDER BY CASE k.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, k.created_at DESC ${scenario ? 'LIMIT ?' : ''}`)
    .all(...(scenario ? [businessId, scenario, limit] : [businessId]));
}

async function overview(db, businessId, { scenario = null, nowMs = Date.now() } = {}) {
  const { rows, preview } = await rowsFor(db, businessId, { nowMs });
  const last = rows.reduce((a, r) => Math.max(a, r.created_at), 0);
  const counts = new Map();
  for (const r of rows) {
    const c = counts.get(r.scenario) || { n: 0, csps: new Set(), asks: 0 };
    c.n += 1; c.csps.add(r.me); if (r.rec) c.asks += 1;
    counts.set(r.scenario, c);
  }
  const total = rows.length || 1;
  const scenarios = SCENARIOS.map((s) => {
    const c = counts.get(s.key) || { n: 0, csps: new Set(), asks: 0 };
    return { key: s.key, title: s.title, severity: s.severity, effect: s.effect, effect_words: WORDS[s.effect], means: s.means, count: c.n, csps: c.csps.size, share_pct: Math.round((c.n / total) * 1000) / 10, asks: c.asks };
  }).sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.severity] - { high: 0, medium: 1, low: 2 }[b.severity]) || b.count - a.count);
  const reviewed = new Set(rows.map((r) => r.me)).size;
  const out = {
    available: rows.length > 0, preview, as_of: last || null, diagnoses: rows.length, csps_reviewed: reviewed,
    summary: {
      push: scenarios.filter((s) => s.effect === 'raise').reduce((a, s) => a + s.count, 0),
      step_back: scenarios.filter((s) => s.effect === 'lower').reduce((a, s) => a + s.count, 0),
      needs_person: scenarios.filter((s) => s.effect === 'none' && s.severity !== 'low').reduce((a, s) => a + s.count, 0),
      nothing: scenarios.filter((s) => s.effect === 'none' && s.severity === 'low').reduce((a, s) => a + s.count, 0),
    },
    scenarios,
  };
  if (scenario) {
    out.examples = (await rowsFor(db, businessId, { scenario, limit: 40, nowMs })).rows.map((r) => ({
      code: r.code, name: r.name, product: r.product, severity: r.severity, assessment: r.assessment, evidence: r.evidence ? JSON.parse(r.evidence) : [], also: r.also_json ? JSON.parse(r.also_json) : [],
      recommendation: r.rec || null, at: r.created_at,
    }));
  }
  return out;
}

/** What the review found about one CSP, scheme by scheme: the latest diagnosis of each. */
function forCsp(db, businessId, cspCode) {
  const titles = Object.fromEntries(SCENARIOS.map((s) => [s.key, { title: s.title, effect: s.effect, means: s.means }]));
  return latestRows(db, businessId).filter((r) => r.code === cspCode).map((r) => ({
    product: r.product, scenario: r.scenario, title: (titles[r.scenario] || {}).title || r.scenario, effect: (titles[r.scenario] || {}).effect || 'none', severity: r.severity,
    assessment: r.assessment, evidence: r.evidence ? JSON.parse(r.evidence) : [], recommendation: r.rec || null, at: r.created_at,
  }));
}

module.exports = { overview, forCsp };
