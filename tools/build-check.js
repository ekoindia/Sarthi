'use strict';

// Build step for a Node backend: prove every server module loads/parses and the app
// wiring is valid, without starting a listener. Exits non-zero on any require error.
//
// It ALSO runs a true reachability scan (docs/architecture/module-wiring.md §4): every non-test source
// module under src/ must be reachable by following require() edges from the process entry
// (apps/server/src/index.js). This is the regression guard for Verify-gate finding #2 — a new
// module built but never mounted fails the build here instead of silently shipping as an
// orphan the running app doesn't contain.

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');

// --- Reachability scan: walk require() edges from the entry and diff against src/. ------
function reachabilityOrphans() {
  const ENTRY = path.join(ROOT, 'apps/server/src/index.js');
  const SRC = path.join(ROOT, 'src');

  // Every non-test .js under src/, excluding test files and served client assets:
  //   *.test.js / __tests__/*  → run by the test runner, not the app entry.
  //   apps/server/src/public/*      → browser assets served over HTTP + loaded from index.html,
  //                              reachable through the static route, never via require().
  const allSrc = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '__tests__' || e.name === 'public') continue;
        walk(f);
        continue;
      }
      if (!f.endsWith('.js') || f.endsWith('.test.js')) continue;
      allSrc.push(f);
    }
  })(SRC);

  const reached = new Set();
  const resolveReq = (from, spec) => {
    if (!spec.startsWith('.')) return null;
    const p = path.resolve(path.dirname(from), spec);
    for (const c of [p, `${p}.js`, path.join(p, 'index.js')]) {
      try {
        if (fs.statSync(c).isFile()) return c;
      } catch {
        /* keep trying */
      }
    }
    return null;
  };
  const visit = (file) => {
    if (reached.has(file)) return;
    reached.add(file);
    const src = fs.readFileSync(file, 'utf8');
    const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(src))) {
      const r = resolveReq(file, m[1]);
      if (r && r.endsWith('.js')) visit(r);
    }
  };
  visit(ENTRY);

  return allSrc.filter((f) => !reached.has(f)).map((f) => path.relative(ROOT, f));
}

// --- Web reachability scan: walk import/export edges from the web entry and diff against apps/web/src.
// The src/ scan above deliberately excludes apps/web/ (a separate Vite app at repo root). This closes
// that gap: every designed-UI source file under apps/web/src/ must be reachable from the single web
// entry (apps/web/src/main.tsx), so a feature screen/component that is built but never mounted fails
// the build here instead of shipping as a UI orphan the served app does not contain. Config and
// test tooling (*.config.ts, __tests__/, *.test|spec.*, test setup) are not UI and are excluded.
function webOrphans() {
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  const ENTRY = path.join(WEB_SRC, 'main.tsx');
  if (!fs.existsSync(ENTRY)) return []; // no web app present → nothing to assert
  const CODE_EXT = ['.ts', '.tsx', '.js', '.jsx'];
  const isTestOrConfig = (f) =>
    /\.test\.[jt]sx?$/.test(f) ||
    /\.spec\.[jt]sx?$/.test(f) ||
    /\.config\.[jt]s$/.test(f) ||
    /\.d\.ts$/.test(f) ||
    f.endsWith('setupTests.ts');

  const allSrc = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '__tests__' || e.name === 'test' || e.name === 'e2e' || e.name === 'node_modules') continue;
        walk(f);
        continue;
      }
      if (!CODE_EXT.includes(path.extname(f))) continue;
      if (isTestOrConfig(f)) continue;
      allSrc.push(f);
    }
  })(WEB_SRC);

  const resolveReq = (from, spec) => {
    if (!spec.startsWith('.')) return null; // bare package import → node_modules, not UI source
    const p = path.resolve(path.dirname(from), spec);
    const cands = [p];
    for (const ext of CODE_EXT) cands.push(p + ext);
    for (const ext of CODE_EXT) cands.push(path.join(p, 'index' + ext));
    for (const c of cands) {
      try {
        if (fs.statSync(c).isFile() && CODE_EXT.includes(path.extname(c))) return c;
      } catch {
        /* keep trying */
      }
    }
    return null;
  };
  // import ... from '…' | export ... from '…' | export * from '…' | import('…') | require('…')
  const re =
    /(?:import|export)\s+[^'"]*?from\s*['"]([^'"]+)['"]|export\s*\*\s*from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
  const reached = new Set();
  const visit = (file) => {
    if (reached.has(file)) return;
    reached.add(file);
    const src = fs.readFileSync(file, 'utf8');
    // Collect every spec in THIS file before recursing — `re` is a shared /g regex, so
    // recursing mid-iteration would corrupt its lastIndex and drop the parent's remaining edges.
    const specs = [];
    for (const m of src.matchAll(re)) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (spec) specs.push(spec);
    }
    for (const spec of specs) {
      const r = resolveReq(file, spec);
      if (r) visit(r);
    }
  };
  visit(ENTRY);

  return allSrc.filter((f) => !reached.has(f)).map((f) => path.relative(ROOT, f));
}

const modules = [
  'apps/server/src/config.js',
  'apps/server/src/db.js',
  'apps/server/src/adapters.js',
  'apps/server/src/auth.js',
  'apps/server/src/productsAdapter.js',
  'apps/server/src/agent/index.js',
  'apps/server/src/agent/router.js',
  'apps/server/src/app.js',
  'apps/server/src/index.js',
];

for (const m of modules) {
  require(path.join(ROOT, m));
}

// Exercise the composition path against an in-memory DB so wiring bugs surface here.
const { openDb } = require(path.join(ROOT, 'apps/server/src/db.js'));
const { createApp } = require(path.join(ROOT, 'apps/server/src/app.js'));
const db = openDb(':memory:');
const app = createApp(db);
if (typeof app !== 'function') {
  console.error('build-check: createApp did not return a request handler');
  process.exit(1);
}
db.close();

const orphans = reachabilityOrphans();
if (orphans.length) {
  console.error(
    `build-check: ${orphans.length} source file(s) under src/ are not reachable from apps/server/src/index.js ` +
      '(built but never mounted). Wire them into the entry or delete them:'
  );
  for (const o of orphans) console.error(`  - ${o}`);
  process.exit(1);
}

// --- D4: the web build produced a real entry, not the placeholder. -----------------------
// `npm run build` runs build:web before this, so apps/server/src/public/index.html must exist and
// reference the hashed Vite bundle (/assets/index-<hash>.js). This closes the gap that the
// reachability scan above intentionally leaves open: it excludes public/ (browser assets), so
// only this assertion proves the frontend the server serves is the built app, not a placeholder.
const builtIndex = path.join(ROOT, "apps/server/src/public/index.html");
if (!fs.existsSync(builtIndex)) {
  console.error(
    "build-check: apps/server/src/public/index.html is missing — run `npm run build:web` (the web bundle must exist before the server serves it)."
  );
  process.exit(1);
}
const builtHtml = fs.readFileSync(builtIndex, "utf8");
if (!/<script[^>]*type="module"[^>]*src="\/assets\//.test(builtHtml)) {
  console.error(
    "build-check: apps/server/src/public/index.html does not reference a /assets/ module bundle — it looks like the placeholder, not a real `vite build`. Re-run `npm run build:web`."
  );
  process.exit(1);
}

// --- Every designed-UI source file is mounted, not just built. ---------------------------
const uiOrphans = webOrphans();
if (uiOrphans.length) {
  console.error(
    `build-check: ${uiOrphans.length} apps/web/src file(s) are not reachable from apps/web/src/main.tsx ` +
      '(a UI screen/component built but never mounted — the served app does not contain it). ' +
      'Mount them from the app shell/router or delete them:'
  );
  for (const o of uiOrphans) console.error(`  - ${o}`);
  process.exit(1);
}

console.log(
  `build-check: ok — all server modules load, the app composes, every src/ module is reachable from the entry, ` +
    `every apps/web/src UI module is reachable from apps/web/src/main.tsx, and the web build emitted a real /assets/ bundle`
);
