'use strict';

// Requirements-coverage check: computes a real, re-derivable coverage number instead of
// a hand-quoted estimate. It has two real data sources, both already in the repo:
//   1. The acceptance-criteria UNIVERSE — every numbered `AC`/`CC` bullet under a
//      "### N.M Acceptance criteria" or "## 10. Cross-cutting ..." heading in
//      docs/specs/functional-spec.md (the repo's established source of truth — see the "AC
//      numbering" convention every docs/product/tracks/*/test-report.md already cites).
//   2. The EVIDENCE — every markdown table row across docs/product/tracks/*/test-report.md that
//      names a criterion (either explicitly, e.g. "§4.7 AC1", or via a bare "AC1"/"CC1"
//      first cell in a track whose own numbering is confirmed identical to its
//      functional-spec section) and carries a **bold** verdict.
// A criterion is COVERED only if at least one report row gives it a clean PASS (every
// verdict-shaped bold span in that row is PASS with no FAIL/N/A/UNVERIFIABLE alongside
// it) AND no report row anywhere flags an explicit FAIL for it — a proven defect in one
// report always wins over an unrelated PASS in another (e.g. a cross-cutting criterion
// one track satisfies and another, out-of-scope, marks N/A does not get vetoed by the
// N/A; but a criterion one track proves broken does not get rehabilitated by a milder
// "N/A"/partial verdict elsewhere). A lone mixed verdict like "PASS (x half); N/A (y
// half)" is intentionally NOT counted as covered on its own, so the number reported here
// cannot be inflated by partial passes.
//
// No network, no deps, no changes to package.json (out of this track's file scope) — run
// directly: `node tools/coverage-check.js`.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SPEC_FILE = path.join(ROOT, 'docs', 'specs', 'functional-spec.md');
const TRACKS_DIR = path.join(ROOT, 'docs', 'product', 'tracks');

// Only these tracks' bare "AC<n>"/"CC<n>" first-cell ids are trusted as identical to a
// functional-spec section's own numbering (verified by comparing each track's max AC
// number against that section's AC count before adding it here). Notably excludes
// entities-products, whose test-report explicitly uses its own AC1-AC10 numbering
// (pagination/filtering/tenant-scoping) unrelated to functional-spec §3.5's AC1-AC4.
const BARE_AC_SECTION = {
  'entities-businesses': '1.6',
  'entities-micro-entrepren': '2.5',
  'entities-goals': '4.7',
  'entities-achievements': '5.7',
};

// Chronological merge order (oldest first, per `git log --all --oneline`) so that when
// more than one report evidences the same criterion, the later (re-verify) report's
// verdict wins over the earlier (initial implementer) one.
const CHRONOLOGICAL_TRACKS = [
  'agent-engine',
  'db-schema',
  'entities-businesses',
  'entities-micro-entrepren',
  'entities-products',
  'entities-goals',
  'entities-achievements',
  'security-scope-isolation',
  'llm-provider-adapters',
  'llm-settings-ui',
  'coverage-achievements-mi',
  'coverage-goals-businesse',
  'coverage-bulk',
  'resolve-adapters-orphan',
  'prune-agent-domain-orpha',
];

function key(section, type, num) {
  return `${section}#${type}${num}`;
}

// --- 1. Universe: every numbered AC/CC bullet in functional-spec.md, with its section. ---
function loadUniverse() {
  const lines = fs.readFileSync(SPEC_FILE, 'utf8').split('\n');
  const universe = new Map();
  let section = null;
  for (const line of lines) {
    const sub = line.match(/^###\s+(\d+)\.(\d+)\s/);
    if (sub) {
      section = `${sub[1]}.${sub[2]}`;
      continue;
    }
    const top = line.match(/^##\s+(\d+)\.\s/);
    if (top) {
      section = top[1];
      continue;
    }
    const bullet = line.match(/^-\s*(AC|CC)(\d+):\s*(.*)$/);
    if (bullet && section) {
      const type = bullet[1];
      const num = bullet[2];
      universe.set(key(section, type, num), {
        section,
        type,
        num,
        text: bullet[3].trim(),
      });
    }
  }
  return universe;
}

// --- 2. Evidence: scan every test-report.md table row for a criterion id + verdict. ----
function verdictSpans(line) {
  const spans = [];
  const re = /\*\*([^*]+)\*\*/g;
  let m;
  while ((m = re.exec(line))) {
    if (/PASS|FAIL|N\/A|UNVERIFIABLE/i.test(m[1])) spans.push(m[1].trim());
  }
  return spans;
}

function isCleanPass(spans) {
  return spans.length > 0 && spans.every((s) => /PASS/i.test(s) && !/FAIL|N\/A|UNVERIFIABLE/i.test(s));
}

function hasFail(spans) {
  return spans.some((s) => /FAIL/i.test(s));
}

// Collects every table row across every test-report.md that names a criterion, keyed by
// criterion — NOT last-file-wins, because different tracks legitimately test different
// facets of the same cross-cutting criterion (one track's genuine PASS should not be
// erased by another, unrelated track's "N/A — out of scope for this module" on the same
// row id).
function loadEvidenceRows() {
  const rows = new Map(); // key -> [{ covered, isFail, spans, track, line }]
  const order = CHRONOLOGICAL_TRACKS.filter((t) => fs.existsSync(path.join(TRACKS_DIR, t, 'test-report.md')));
  const allDirs = fs.readdirSync(TRACKS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const unknown = allDirs.filter((d) => !order.includes(d));
  const scanOrder = [...unknown, ...order];

  for (const track of scanOrder) {
    const file = path.join(TRACKS_DIR, track, 'test-report.md');
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (!line.trim().startsWith('|')) return;
      let section = null;
      let type = null;
      let num = null;

      const explicit = line.match(/§\s*(\d+(?:\.\d+)?)\s+(AC|CC)(\d+)/);
      if (explicit) {
        section = explicit[1];
        type = explicit[2];
        num = explicit[3];
      } else {
        const bare = line.match(/^\s*\|\s*(AC|CC)\s*(\d+)\b/);
        if (bare) {
          type = bare[1];
          num = bare[2];
          section = type === 'CC' ? '10' : BARE_AC_SECTION[track] || null;
        }
      }
      if (!section || !type || !num) return;

      const spans = verdictSpans(line);
      if (spans.length === 0) return; // no parseable verdict on this row — skip, don't guess

      const k = key(section, type, num);
      if (!rows.has(k)) rows.set(k, []);
      rows.get(k).push({
        cleanPass: isCleanPass(spans),
        isFail: hasFail(spans),
        spans,
        track,
        line: idx + 1,
      });
    });
  }
  return rows;
}

// Resolve each criterion's rows to one final verdict: an explicit FAIL anywhere always
// wins (a proven defect can't be masked by an unrelated PASS/N/A elsewhere); otherwise
// covered if any row is a clean PASS; otherwise not covered.
function resolveEvidence(rowsByKey) {
  const resolved = new Map();
  for (const [k, rowList] of rowsByKey) {
    const failRow = rowList.find((r) => r.isFail);
    const passRow = rowList.find((r) => r.cleanPass);
    const covered = !failRow && !!passRow;
    const shown = failRow || passRow || rowList[rowList.length - 1];
    resolved.set(k, { covered, spans: shown.spans, track: shown.track, line: shown.line });
  }
  return resolved;
}

function main() {
  const universe = loadUniverse();
  const evidence = resolveEvidence(loadEvidenceRows());

  const rows = [...universe.keys()].sort().map((k) => {
    const u = universe.get(k);
    const e = evidence.get(k);
    return {
      key: k,
      section: u.section,
      text: u.text,
      status: !e ? 'NOT EVALUATED' : e.covered ? 'COVERED' : 'NOT COVERED',
      spans: e ? e.spans : [],
      source: e ? `docs/product/tracks/${e.track}/test-report.md:${e.line}` : null,
    };
  });

  const total = rows.length;
  const covered = rows.filter((r) => r.status === 'COVERED').length;
  const notCovered = rows.filter((r) => r.status === 'NOT COVERED').length;
  const notEvaluated = rows.filter((r) => r.status === 'NOT EVALUATED').length;
  const pct = total ? Math.round((covered / total) * 1000) / 10 : 0;

  console.log('coverage-check: requirements coverage against docs/specs/functional-spec.md');
  console.log(`  universe : ${total} numbered AC/CC criteria (§1.6 .. §10)`);
  console.log(`  covered  : ${covered}`);
  console.log(`  not covered (evaluated, not a clean PASS): ${notCovered}`);
  console.log(`  not evaluated (no test-report evidence found): ${notEvaluated}`);
  console.log(`  coverage : ${pct}% (${covered}/${total})`);
  console.log('');

  const gaps = rows.filter((r) => r.status !== 'COVERED');
  if (gaps.length) {
    console.log(`Criteria not counted as covered (${gaps.length}):`);
    for (const g of gaps) {
      const verdict = g.spans.length ? g.spans.join('; ') : '(no verdict found)';
      console.log(`  [§${g.section} ${g.key.split('#')[1]}] ${g.status} — ${verdict}`);
      if (g.source) console.log(`      evidence: ${g.source}`);
      console.log(`      "${g.text}"`);
    }
  }

  console.log('');
  console.log(`coverage-check: ok — computed from ${total} criteria in docs/specs/functional-spec.md and ` +
    `${[...evidence.keys()].length} evidenced verdicts across docs/product/tracks/*/test-report.md`);
}

if (require.main === module) main();

module.exports = { loadUniverse, verdictSpans, isCleanPass, hasFail, resolveEvidence, loadEvidenceRows, key, main };
