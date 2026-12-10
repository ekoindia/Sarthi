'use strict';

// 7 real, distinct message "tones" for SARA's daily digest — same real
// numbers every day (they're the point), different real wording wrapping
// them, so a CSP getting this every day for months doesn't read the exact
// same sentence on repeat. Deliberately NOT randomized per character/word —
// a fixed small set of genuinely different, natural Hinglish (Roman-script
// Hindi) encouragement lines that a human actually wrote, picked per send
// by pickVariant() below. Hinglish, not Devanagari — per the real example
// message the user gave 2026-08-27 ("Namaste Abhimanyu Kumar Singh ji!
// Is mahine ab tak: PMJJBY-1, PMSBY-6...").

const VARIANTS = [
  { key: 'v1', encouragement: 'Aap apne aaj ke focus par thoda dhyan dein. Chhote-chhote prayason se achhi progress ho sakti hai. 👍' },
  { key: 'v2', encouragement: 'Aaj thoda extra effort lagayein — target door nahi hai! 💪' },
  { key: 'v3', encouragement: 'Har grahak ko is scheme ke baare mein batana na bhoolein aaj. 🙌' },
  { key: 'v4', encouragement: 'Bas thoda sa focus aur yeh target aasani se pura ho jayega. ✨' },
  { key: 'v5', encouragement: 'Aaj ke din ko is scheme ke liye khaas banayein. 🎯' },
  { key: 'v6', encouragement: 'Choti shuruaat se badi safalta milti hai — aaj try karein. 🌱' },
  { key: 'v7', encouragement: 'Aapki mehnat rang layegi, bas aaj thoda dhyan dein. 🙏' },
];

const VARIANTS_BY_KEY = Object.fromEntries(VARIANTS.map((v) => [v.key, v]));

// Laplace-smoothed real "did this variant actually correlate with real
// progress" rate: (progressed + 1) / (sent + 2). The +1/+2 prior stops a
// single early lucky hit (1/1 = 100%) from permanently dominating
// selection before there's enough real data to trust it, and keeps a
// never-tried variant's score meaningfully below one with a real track
// record instead of tied at 0.
function score(stat) {
  const sent = (stat && stat.sent) || 0;
  const progressed = (stat && stat.progressed) || 0;
  return (progressed + 1) / (sent + 2);
}

// Real, lightweight bandit over real business outcomes: 85% of the time
// pick whichever variant's real historical (sent, progressed) record scores
// best; 15% of the time explore a random variant anyway, so a variant that
// hasn't been tried recently still keeps accumulating real data instead of
// being starved forever by an early leader. `stats`: { [variantKey]: {
// sent, delivered, progressed } }. `rand` is injectable for deterministic
// tests — defaults to the real Math.random.
const EXPLORE_RATE = 0.15;
function pickVariant(stats, rand = Math.random) {
  if (rand() < EXPLORE_RATE) {
    return VARIANTS[Math.floor(rand() * VARIANTS.length)].key;
  }
  let bestKey = VARIANTS[0].key;
  let bestScore = -1;
  for (const v of VARIANTS) {
    const s = score(stats[v.key]);
    if (s > bestScore) {
      bestScore = s;
      bestKey = v.key;
    }
  }
  return bestKey;
}

// The same pick, but never the variant this CSP got on its last digest, so the closing line is different every day.
function pickVariantExcluding(stats, rand = Math.random, excludeKey = null) {
  const pool = VARIANTS.filter((v) => v.key !== excludeKey);
  if (rand() < EXPLORE_RATE) return pool[Math.floor(rand() * pool.length)].key;
  let bestKey = pool[0].key;
  let bestScore = -1;
  for (const v of pool) {
    const sc = score(stats[v.key]);
    if (sc > bestScore) { bestScore = sc; bestKey = v.key; }
  }
  return bestKey;
}

module.exports = { VARIANTS, VARIANTS_BY_KEY, pickVariant, pickVariantExcluding, score, EXPLORE_RATE };
