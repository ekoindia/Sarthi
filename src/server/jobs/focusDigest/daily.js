'use strict';

// What changes in the SARA digest from one day to the next. The digest (Meta template "focus_product_weekly", two variables) already went out every day with fresh numbers, but a CSP
// still read the SAME scheme as "today's focus" and, because the wording picker favoured the best-scoring line, usually the same closing line. From now on each day differs in four ways:
//   1. THE SCHEME OF THE DAY rotates with the weekday (Mon PMJDY, Tue PMJJBY, Wed APY, Thu PMSBY, Fri and Sat the scheme this CSP is furthest behind on, Sun the usual focus).
//      If the CSP has nothing left to do on that scheme, it falls back to the scheme the focus planner chose for them, so nobody is told to chase a finished target.
//   2. THE OPENING LINE changes (three phrasings), and 3. A SHORT TIP about the scheme of the day (three per scheme), both rotating by day and offset per CSP, so two CSPs
//      do not get the same words on the same day.
//   4. THE CLOSING LINE is never the one the CSP got yesterday.
// And when the CSP's count on the scheme they were told about last time has gone up, the message says so. Everything stated is a real number from the CSP's own goals;
// the tips are plain, long-standing facts about each scheme. Hinglish in Roman script, one line (Meta rejects newlines in a parameter), same template.

const WEEKDAY_SCHEME = { 1: 'pmjdy', 2: 'pmjjby', 3: 'apy', 4: 'pmsby', 5: 'gap', 6: 'gap', 0: null }; // UTC weekday: 0 Sunday

const OPENERS = [
  (counts) => `Is mahine ab tak: ${counts} enrolment hue hain.`,
  (counts) => `Ab tak ka hisaab: ${counts}.`,
  (counts) => `Aapki is mahine ki progress: ${counts}.`,
];

// Plain facts, nothing to promise: what the scheme is and what it costs the customer.
const TIPS = {
  pmjjby: [
    'Tip: PMJJBY mein sirf 436 rupaye saal mein 2 lakh ka jeevan bima milta hai.',
    'Tip: Jinke paas bank khata hai aur umar 18 se 50 saal hai, unko PMJJBY ke baare mein zaroor bataiye.',
    'Tip: PMJJBY ka premium khate se apne aap kat jata hai, grahak ko baar-baar kuch karna nahi padta.',
  ],
  pmsby: [
    'Tip: PMSBY mein sirf 20 rupaye saal mein 2 lakh tak ka accident bima milta hai.',
    'Tip: PMSBY har us grahak ko bataiye jiska bank khata hai, premium bahut kam hai.',
    'Tip: Ek hi grahak ko PMJJBY aur PMSBY dono dilwayein, dono ka premium khate se kat jata hai.',
  ],
  apy: [
    'Tip: APY mein 60 saal ke baad har mahine 1000 se 5000 rupaye tak pension milti hai.',
    'Tip: APY jaldi shuru karne par mahine ka hissa kam rehta hai, yeh grahak ko samjhayein.',
    'Tip: Jin grahakon ko pension ki fikar hai, unse APY ke baare mein aaj baat karein.',
  ],
  pmjdy: [
    'Tip: PMJDY mein zero balance khata khulta hai, grahak ko RuPay card bhi milta hai.',
    'Tip: Jis ghar mein koi bank khata nahi hai, wahan PMJDY khata khulwane ki baat karein.',
    'Tip: Naya khata khulwane ke baad usi grahak ko bima aur pension ke baare mein bhi batayein.',
  ],
};

const SCHEME_LABELS = { pmjjby: 'PMJJBY', pmsby: 'PMSBY', apy: 'APY', pmjdy: 'PMJDY' };

const dayIndex = (dayKey) => Math.floor(Date.parse(`${dayKey}T00:00:00Z`) / 86400000);
const hash = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 100003, 7);
const weekdayOf = (dayKey) => new Date(`${dayKey}T00:00:00Z`).getUTCDay();

// -> the entry to talk about today: the scheme of the day when there is something left to do on it, else the planner's focus.
function pickTodaysFocus(dfsEntries, focusEntry, dayKey) {
  const theme = WEEKDAY_SCHEME[weekdayOf(dayKey)];
  if (theme === 'gap') {
    const furthest = [...dfsEntries].filter((e) => e.gap > 0).sort((a, b) => b.gap - a.gap)[0];
    return furthest || focusEntry;
  }
  if (theme) {
    const e = dfsEntries.find((x) => x.product === theme);
    if (e && e.gap > 0) return e;
  }
  return focusEntry;
}

// -> { opener, tip, progressLine } for this CSP on this day.
function dailyParts({ dayKey, meId, todays, priorAction, dfsEntries }) {
  const offset = hash(meId);
  const d = dayIndex(dayKey);
  const opener = OPENERS[(d + offset) % OPENERS.length];
  const tips = TIPS[todays.product] || [];
  const tip = tips.length ? tips[(d + offset) % tips.length] : null;
  let progressLine = null;
  if (priorAction && priorAction.action === 'messaged' && priorAction.focus_product && priorAction.progress_value_at_send != null) {
    const was = dfsEntries.find((e) => e.product === priorAction.focus_product);
    const gained = was ? Number(was.progress_value) - Number(priorAction.progress_value_at_send) : 0;
    if (gained > 0) progressLine = `Pichhle message ke baad ${SCHEME_LABELS[was.product]} mein ${gained} naye enrolment hue, shabaash! 👏`;
  }
  return { opener, tip, progressLine };
}

module.exports = { pickTodaysFocus, dailyParts, WEEKDAY_SCHEME, OPENERS, TIPS, dayIndex };
