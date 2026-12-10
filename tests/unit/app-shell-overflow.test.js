'use strict';

// Regression guard for the horizontal-overflow bug (docs/product/attachments/req_ms7hh0iz-0.png):
// on every route, .app-main combined a grid-track-computed width with horizontal padding,
// and without a global `box-sizing: border-box` reset the browser's content-box default
// made the shell render wider than the viewport, clipping right-edge content (the
// "Nudge the Agent" button, status labels, due dates). Fixed in apps/web/src/app/app-shell.css
// (commit 82f8dd2).
//
// This is a source-level check, not a rendered-layout check: jsdom (the only DOM available
// without a real browser) does not implement CSS layout, so it cannot compute scrollWidth/
// clientWidth the way a real engine does. The actual rendered-viewport assertion lives in
// tests/e2e/no-horizontal-overflow.spec.ts, written in this track but intentionally not run
// here (this worktree does not serve the app) — it runs post-merge against the assembled
// app. These tests instead pin the specific CSS invariants + wiring the fix depends on, so a
// future edit that silently drops the box-sizing reset, the overflow-x guard, or the CSS
// import fails fast in a unit run rather than only surfacing in a full e2e pass.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CSS_PATH = path.join(__dirname, '../../web/src/app/app-shell.css');
const APP_SHELL_TSX_PATH = path.join(__dirname, '../../web/src/app/AppShell.tsx');

function readCss() {
  return fs.readFileSync(CSS_PATH, 'utf8');
}

// AC1: a global box-sizing: border-box reset must exist and apply to every element
// (including ::before/::after), not just .app-main — a scoped fix would leave the same
// bug lurking in any other element that combines a computed width with padding/border.
test('AC1 — app-shell.css applies a global box-sizing: border-box reset to all elements', () => {
  const css = readCss();
  const universalResetMatch = css.match(
    /\*\s*,\s*\*::before\s*,\s*\*::after\s*\{([^}]*)\}/,
  );
  assert.ok(
    universalResetMatch,
    'expected a `*, *::before, *::after { ... }` universal selector block in app-shell.css',
  );
  assert.match(
    universalResetMatch[1],
    /box-sizing:\s*border-box/,
    'the universal selector block must set box-sizing: border-box',
  );
});

// AC2: html/body must not themselves introduce horizontal scroll room (stray margin) and
// must clip an overflow-x that does still occur, matching what the e2e guard measures
// (document.documentElement.scrollWidth vs clientWidth — see spec comment).
test('AC2 — html/body have no default margin and overflow-x is contained', () => {
  const css = readCss();
  const htmlBodyMatch = css.match(/html\s*,\s*body\s*\{([^}]*)\}/);
  assert.ok(htmlBodyMatch, 'expected an `html, body { ... }` rule in app-shell.css');
  assert.match(htmlBodyMatch[1], /margin:\s*0/, 'html/body must reset margin to 0');
  assert.match(
    htmlBodyMatch[1],
    /overflow-x:\s*hidden/,
    'html/body must set overflow-x: hidden as a backstop against residual overflow',
  );
});

// AC3: .app-main is exactly the element the bug report named ("combines a grid-track-
// computed width with horizontal padding") — pin that it still has horizontal padding
// (so this test would fail loudly if a future edit "fixed" the bug by deleting the
// padding instead of relying on the border-box reset) and that nothing re-declares a
// content-box override that would defeat the global reset for this element specifically.
test('AC3 — .app-main keeps its horizontal padding and does not opt back into content-box', () => {
  const css = readCss();
  const appMainMatch = css.match(/\.app-main\s*\{([^}]*)\}/);
  assert.ok(appMainMatch, 'expected an `.app-main { ... }` rule in app-shell.css');
  assert.match(
    appMainMatch[1],
    /padding:/,
    '.app-main should still carry padding — the fix is the border-box reset, not removing padding',
  );
  assert.doesNotMatch(
    appMainMatch[1],
    /box-sizing:\s*content-box/,
    '.app-main must not override the global border-box reset back to content-box',
  );
});

// AC4: the fix must be loaded on every route, not just some pages — the bug report showed
// clipping on the dashboard/plans/plan-detail screens alike. AppShell.tsx is the single
// component every authenticated route mounts through, so the CSS import must be a static,
// unconditional top-level import there (not inside a branch/effect that could skip it for
// some session states or routes).
test('AC4 — AppShell.tsx imports app-shell.css as a static, unconditional top-level import', () => {
  const src = fs.readFileSync(APP_SHELL_TSX_PATH, 'utf8');
  const importLine = src
    .split('\n')
    .find((line) => line.includes("app-shell.css"));
  assert.ok(importLine, 'expected AppShell.tsx to import ./app-shell.css');
  assert.match(
    importLine.trim(),
    /^import\s+['"]\.\/app-shell\.css['"];?$/,
    `expected a static top-level \`import './app-shell.css'\` statement, got: ${importLine.trim()}`,
  );
});
