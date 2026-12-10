'use strict';

// Named text-parsers a data source can apply to a raw sheet column before the
// evaluator ever sees it — e.g. a column that reads "3 Days inactive" or
// "No transaction data" instead of a plain number. Registered by name (not
// arbitrary code) for the same reason evaluator.js's conditions are structured
// rules, not a sandbox: a Job definition should never be able to run code.

// "3 Days inactive" -> 3. "No transaction data" (or anything with no leading
// number) -> null, NEVER 0 — a missing reading is not the same as "zero days
// inactive," and the evaluator already treats a null field as "never matches"
// so this alone implements the "unknown inactivity is never notified" rule.
function inactivityDaysText(raw) {
  const match = String(raw ?? '').match(/(\d+)/);
  return match ? Number(match[1]) : null;
}

// Identity parser — lets a Job alias a raw column to a clean field name
// (e.g. `as: 'cspCode'`) purely to get resolveSourceField's normalized/prefix
// matching below, without needing to type the sheet's exact literal header
// text (which may carry stray whitespace, e.g. "CSP Code " with a trailing
// space) directly into every condition/recipient field.
function passthrough(raw) {
  return raw;
}

const TRANSFORMS = { inactivity_days_text: inactivityDaysText, passthrough };

function normalizeHeader(h) {
  return String(h ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Real sheet columns aren't always a stable prefix + a changing month suffix
// (resolveSourceField's prefix match below, e.g. "Total Login Day" ->
// "Total Login Day (Aug'26)", handles that case fine). Found live
// 2026-08-27 auditing the 3 other month-tagged syncs (Total Transactions,
// mATM Transactions, Passbook Printing): the real "Calling Sheet New" KEEPS
// last month's column alongside this month's (e.g. "Total Transaction Count
// July'26" AND "...August'26" both present at once), so a bare stable
// prefix would be genuinely AMBIGUOUS — Object.keys() iteration order
// happens to put last month's (stale) column first, so a naive prefix match
// would silently start reading last month's frozen number as if it were
// live, not fail loudly. And one field ("Aug'26 Target") has the month as a
// PREFIX, not a suffix, which prefix-matching can't reach at all, and a bare
// "Target" suffix match would collide with the unrelated "DFS Slab Target"
// column.
//
// The real fix: a Job's fieldTransforms `sourceField` may contain the
// literal tokens `{{MMMM'YY}}` (full month name, e.g. "August'26") or
// `{{MMM'YY}}` (abbreviated, e.g. "Aug'26") — substituted with the REAL
// current UTC month/year before any matching happens, so the configured
// field always resolves to this month's exact column, every month, with no
// ambiguity against a same-named prior-month column sitting right next to
// it in the same sheet.
//
// `{{PREV_MMMM'YY}}`/`{{PREV_MMM'YY}}` (added 2026-09-04): the PRECEDING
// calendar month — for a real case found live where a metric (SBI Kiosk's
// "Total Transactions") has no per-CSP target column on the sheet at all,
// so the business's own real fallback is "last month's actual reading
// becomes this month's target." Rolls over correctly every month with no
// manual maintenance, same as the current-month tokens.
function substituteDateTokens(sourceField, now) {
  const yy = String(now.getUTCFullYear()).slice(-2);
  const month = now.getUTCMonth();
  const prevMonthIndex = (month + 11) % 12;
  const prevYy = month === 0 ? String(now.getUTCFullYear() - 1).slice(-2) : yy;
  return String(sourceField ?? '')
    .split("{{MMMM'YY}}").join(`${MONTH_FULL[month]}'${yy}`)
    .split("{{MMM'YY}}").join(`${MONTH_ABBR[month]}'${yy}`)
    .split("{{PREV_MMMM'YY}}").join(`${MONTH_FULL[prevMonthIndex]}'${prevYy}`)
    .split("{{PREV_MMM'YY}}").join(`${MONTH_ABBR[prevMonthIndex]}'${prevYy}`);
}

// Real sheets rename date/month-suffixed columns over time (e.g. "Inactivity
// Days Aug'26" becomes "Inactivity Days Sep'26" next month) — matching this
// codebase's own reference doc, which explicitly resolves such columns by
// case-insensitive, whitespace-normalized PREFIX, not exact text, for exactly
// this reason. Tries an exact normalized match first (cheaper, and correct
// for columns that never change), then falls back to "row header starts with
// sourceField" so a Job's fieldTransforms config doesn't silently stop
// working the month the sheet's header text changes. `sourceField` is
// resolved through substituteDateTokens() first, so a `{{MMMM'YY}}`/
// `{{MMM'YY}}` token always means THIS run's real current month, not
// whatever month the config was originally typed in.
function resolveSourceField(row, sourceField, now = new Date()) {
  const resolved = substituteDateTokens(sourceField, now);
  if (resolved in row) return row[resolved];
  const target = normalizeHeader(resolved);
  for (const key of Object.keys(row)) {
    if (normalizeHeader(key) === target) return row[key];
  }
  for (const key of Object.keys(row)) {
    if (normalizeHeader(key).startsWith(target)) return row[key];
  }
  return undefined;
}

// applyFieldTransforms(row, transforms, now) -> row with derived fields
// added. `transforms`: [{ sourceField, as, parser }]. Unknown parser names
// or a missing sourceField are silently no-ops (the derived field is just
// absent, same as any other missing field) rather than throwing — a typo in
// a Job's config shouldn't take down every row in a run. `now` (default the
// real current time) is what a `{{MMMM'YY}}`/`{{MMM'YY}}` token in a
// sourceField resolves against — a caller running a historical replay would
// pass the real date being replayed instead.
function applyFieldTransforms(row, transforms, now = new Date()) {
  if (!Array.isArray(transforms) || transforms.length === 0) return row;
  let out = row;
  for (const t of transforms) {
    const fn = t && TRANSFORMS[t.parser];
    if (!fn || !t.sourceField || !t.as) continue;
    if (out === row) out = { ...row };
    out[t.as] = fn(resolveSourceField(row, t.sourceField, now));
  }
  return out;
}

module.exports = { TRANSFORMS, inactivityDaysText, passthrough, applyFieldTransforms, resolveSourceField, substituteDateTokens };
