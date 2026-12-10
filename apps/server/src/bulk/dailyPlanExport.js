'use strict';

const crypto = require('node:crypto');

// Builds and validates the canonical `daily-plan.v1` .md hand-off artifact —
// docs/architecture/data-model.md §5. This is the "export" half of the bulk-io track: parsing here
// means re-reading a generated document back out (front-matter + checksum) so a
// caller can verify integrity before/after storage, matching §5.5's stability
// guarantees. Rendering of the Nudge/plan *content* (what/why/cta) is owned by the
// agent-planning track; this module only owns the document's fixed shape.

const SCHEMA_VERSION = 'daily-plan.v1';
const CHANNELS = ['sms', 'whatsapp', 'email', 'call'];

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function computeTotals(entrepreneurs) {
  const byChannel = { sms: 0, whatsapp: 0, email: 0, call: 0 };
  let nudgeCount = 0;
  for (const me of entrepreneurs) {
    for (const nudge of me.nudges || []) {
      nudgeCount += 1;
      if (byChannel[nudge.channel] !== undefined) byChannel[nudge.channel] += 1;
    }
  }
  return { entrepreneurs: entrepreneurs.length, nudges: nudgeCount, by_channel: byChannel };
}

function renderSendWindow(sw) {
  if (!sw) return null;
  return `{ earliest: "${sw.earliest}", latest: "${sw.latest}", tz: "${sw.tz}" }`;
}

function renderNudgeBlock(nudge) {
  const lines = [`#### Nudge ${nudge.id}`];
  lines.push(`- **goal_ref:** ${nudge.goalRef}`);
  lines.push(`- **plan_status:** ${nudge.planStatus}`);
  lines.push(`- **channel:** ${nudge.channel}`);
  if (nudge.priority) lines.push(`- **priority:** ${nudge.priority}`);
  lines.push(`- **language:** ${nudge.language}`);
  lines.push(`- **what:** ${nudge.what}`);
  lines.push(`- **why:** ${nudge.why}`);
  lines.push(`- **cta:** ${nudge.cta}`);
  if (nudge.ctaLink) lines.push(`- **cta_link:** ${nudge.ctaLink}`);
  const sendWindow = renderSendWindow(nudge.sendWindow);
  if (sendWindow) lines.push(`- **send_window:** ${sendWindow}`);
  return lines.join('\n');
}

function renderEntrepreneurBlock(me) {
  const goalsReferenced = (me.goalsReferenced || []).map((g) => `${g.ref} (${g.type})`).join(', ');
  const lines = [`### ${me.fullName} (${me.externalRef})`];
  lines.push(`- business: ${me.business}`);
  lines.push(`- preferred_language: ${me.preferredLanguage}`);
  lines.push(`- goals_referenced: [${goalsReferenced}]`);
  lines.push('');
  lines.push((me.nudges || []).map(renderNudgeBlock).join('\n\n'));
  return lines.join('\n');
}

function renderWithheldSection(withheld) {
  if (!withheld || withheld.length === 0) return null;
  const lines = ['## Withheld', '', '| Micro-entrepreneur | Goal | Channel | Reason |', '|---|---|---|---|'];
  for (const w of withheld) {
    lines.push(`| ${w.meName} (${w.meRef}) | ${w.goalRef || ''} | ${w.channel || ''} | ${w.reason} |`);
  }
  return lines.join('\n');
}

function renderBody(input, totals) {
  const parts = [];
  parts.push(`# Daily Nudge Plan — ${input.planDate}`);
  parts.push('');
  parts.push('## Summary');
  parts.push(
    `${totals.entrepreneurs} micro-entrepreneur(s) received ${totals.nudges} nudge(s) for ${input.planDate}.`
  );
  parts.push('');
  parts.push('| Channel | Count |');
  parts.push('|---|---|');
  for (const ch of CHANNELS) parts.push(`| ${ch} | ${totals.by_channel[ch]} |`);
  parts.push('');
  parts.push('## Nudges by Entrepreneur');
  parts.push('');
  parts.push(input.entrepreneurs.map(renderEntrepreneurBlock).join('\n\n'));

  const withheldSection = renderWithheldSection(input.withheld);
  if (withheldSection) {
    parts.push('');
    parts.push(withheldSection);
  }

  if (input.notes) {
    parts.push('');
    parts.push('## Notes');
    parts.push(input.notes);
  }

  return parts.join('\n') + '\n';
}

function renderFrontMatter(input, totals, checksum) {
  const lines = [
    '---',
    `schema: ${SCHEMA_VERSION}`,
    `export_id: ${input.exportId}`,
    `plan_date: ${input.planDate}`,
    `generated_at: ${input.generatedAt}`,
    `scope: ${input.scope}`,
    `business_ref: ${input.scope === 'business' ? input.businessRef : 'null'}`,
    'totals:',
    `  entrepreneurs: ${totals.entrepreneurs}`,
    `  nudges: ${totals.nudges}`,
    `  by_channel: { ${CHANNELS.map((c) => `${c}: ${totals.by_channel[c]}`).join(', ')} }`,
    `checksum: ${checksum}`,
    '---',
  ];
  return lines.join('\n');
}

// input: {
//   exportId, planDate, generatedAt, scope: 'platform'|'business', businessRef,
//   entrepreneurs: [{ fullName, externalRef, business, preferredLanguage,
//     goalsReferenced: [{ref, type}], nudges: [{...}] }],
//   withheld?: [{ meName, meRef, goalRef?, channel?, reason }],
//   notes?: string,
// }
function buildDailyPlanMarkdown(input) {
  if (!input || !Array.isArray(input.entrepreneurs)) {
    throw new Error('buildDailyPlanMarkdown: input.entrepreneurs must be an array');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.planDate || '')) {
    throw new Error('buildDailyPlanMarkdown: input.planDate must be an ISO date YYYY-MM-DD');
  }
  if (input.scope !== 'platform' && input.scope !== 'business') {
    throw new Error("buildDailyPlanMarkdown: input.scope must be 'platform' or 'business'");
  }

  const totals = computeTotals(input.entrepreneurs);
  const body = renderBody(input, totals);
  const checksum = 'sha256:' + sha256Hex(body);
  const frontMatter = renderFrontMatter(input, totals, checksum);
  const markdown = frontMatter + '\n' + body;

  return { markdown, checksum, totals };
}

function parseFrontMatter(markdown) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!match) return null;
  const block = match[1];
  const get = (key) => {
    const re = new RegExp(`^${key}:\\s*(.*)$`, 'm');
    const m = re.exec(block);
    return m ? m[1].trim() : null;
  };
  const totalsBlockMatch = /totals:\n((?:  .*\n?)*)/.exec(block);
  const totals = { entrepreneurs: null, nudges: null, by_channel: null };
  if (totalsBlockMatch) {
    const t = totalsBlockMatch[1];
    const e = /entrepreneurs:\s*(\d+)/.exec(t);
    const n = /nudges:\s*(\d+)/.exec(t);
    const byChan = /by_channel:\s*\{([^}]*)\}/.exec(t);
    if (e) totals.entrepreneurs = parseInt(e[1], 10);
    if (n) totals.nudges = parseInt(n[1], 10);
    if (byChan) {
      totals.by_channel = {};
      byChan[1].split(',').forEach((pair) => {
        const [k, v] = pair.split(':').map((s) => s.trim());
        if (k) totals.by_channel[k] = parseInt(v, 10);
      });
    }
  }
  return {
    raw: block,
    bodyStart: match[0].length,
    schema: get('schema'),
    export_id: get('export_id'),
    plan_date: get('plan_date'),
    generated_at: get('generated_at'),
    scope: get('scope'),
    business_ref: get('business_ref'),
    checksum: get('checksum'),
    totals,
  };
}

// Round-trip integrity check (data-model §5.5): confirms the schema version is one
// this module supports and the declared checksum matches the body's actual sha256 —
// "a consumer... must reject a document whose schema it does not support" / "detect
// corruption."
function validateDailyPlanMarkdown(markdown) {
  const errors = [];
  const frontMatter = parseFrontMatter(markdown);
  if (!frontMatter) {
    return { ok: false, errors: ['missing or malformed front-matter block'], frontMatter: null };
  }
  if (frontMatter.schema !== SCHEMA_VERSION) {
    errors.push(`unsupported schema '${frontMatter.schema}' — this module only validates '${SCHEMA_VERSION}'`);
  }
  const body = markdown.slice(frontMatter.bodyStart);
  const actualChecksum = 'sha256:' + sha256Hex(body);
  if (frontMatter.checksum !== actualChecksum) {
    errors.push(`checksum mismatch: front-matter declares '${frontMatter.checksum}', body hashes to '${actualChecksum}'`);
  }
  for (const key of ['export_id', 'plan_date', 'generated_at', 'scope']) {
    if (!frontMatter[key]) errors.push(`front-matter missing required key '${key}'`);
  }
  if (!body.startsWith(`# Daily Nudge Plan — ${frontMatter.plan_date}`)) {
    errors.push('body does not begin with the required H1 title matching plan_date');
  }
  return { ok: errors.length === 0, errors, frontMatter };
}

module.exports = { SCHEMA_VERSION, buildDailyPlanMarkdown, validateDailyPlanMarkdown };
