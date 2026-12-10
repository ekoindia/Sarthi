const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A month in words anyone can read: "Sep-26", "Sep 2026" or "2026-09" all become "September 2026".
 * ("Sep-26" looks like a date, 26 September, so it is never shown as it is.) Anything else is returned untouched.
 */
export function fullMonth(label: string | null | undefined): string {
  if (!label) return '—';
  const s = String(label).trim();
  let m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) return `${NAMES[Number(m[2]) - 1] ?? s} ${m[1]}`;
  m = /^([A-Za-z]{3})[-\s](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const i = SHORT.indexOf(m[1].toLowerCase());
    if (i >= 0) return `${NAMES[i]} ${m[2].length === 2 ? `20${m[2]}` : m[2]}`;
  }
  return s;
}

/** "2026-10-20" -> "20 October" (a day, in words). Anything else is returned untouched. */
export function dayInWords(iso: string | null | undefined): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso)) : null;
  return m ? `${Number(m[3])} ${NAMES[Number(m[2]) - 1] ?? ''}`.trim() : iso ? String(iso) : '—';
}
