'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dm = require('../driverModel');

const datesOf = (ym) => { const [y, m] = ym.split('-').map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`); };
const L = { '2026-07': 'Jul-26', '2026-08': 'Aug-26', '2026-09': 'Sep-26' };
const rows = (code, abm, txn, enrol) => [
  { code, product: 'AVERAGE BALANCE', commission: abm }, { code, product: 'CASH WITHDRAWAL', commission: txn }, { code, product: 'PMSBY', commission: enrol },
];
function fixture(sundayLow) {
  const biz = new Map(); const rmA = new Map(); const rmB = new Map(); const enrol = new Map();
  for (const ym of ['2026-08', '2026-09']) for (const d of datesOf(ym)) {
    const sun = new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
    const t = sun ? 400 : 1000; biz.set(d, t); rmA.set(d, t * 0.6); rmB.set(d, t * 0.4); enrol.set(d, 10);
  }
  const posted = new Map([
    ['Aug-26', [...rows('A', 600, 6000, 100), ...rows('B', 400, 4000, 50)]],
    ['Sep-26', [...rows('A', 620, 6000, 100), ...rows('B', 410, 4000, 50)]],
  ]);
  void sundayLow;
  return { posted, cspRm: new Map([['A', 'R1'], ['B', 'R2']]), biz, rmTxns: new Map([['R1', rmA], ['R2', rmB]]), enrol, labelOf: (m) => L[m], dayFactor: () => 1 };
}

test('a quiet Sunday as the last counted day does not pull the projection down', () => {
  const f = fixture();
  const sun = '2026-10-04'; const sat = '2026-10-03';
  for (const d of datesOf('2026-10')) { if (d <= sun) { const s = new Date(`${d}T00:00:00Z`).getUTCDay() === 0; f.biz.set(d, s ? 400 : 1000); f.rmTxns.get('R1').set(d, (s ? 400 : 1000) * 0.6); f.rmTxns.get('R2').set(d, (s ? 400 : 1000) * 0.4); f.enrol.set(d, 10); } }
  const a = dm.estimateMonth({ ym: '2026-10', lastDate: sat, ...f }).find((r) => r.date === sat && r.level === 'business');
  const b = dm.estimateMonth({ ym: '2026-10', lastDate: sun, ...f }).find((r) => r.date === sun && r.level === 'business');
  assert.ok(Math.abs(b.projected_inr - a.projected_inr) / a.projected_inr < 0.01, `${a.projected_inr} vs ${b.projected_inr}`);
});

test('the RMs add up to the business, and the starting estimate has all the parts', () => {
  const f = fixture();
  const rows2 = dm.estimateMonth({ ym: '2026-10', lastDate: '2026-10-05', ...f });
  const last = rows2.filter((r) => r.date === '2026-10-05');
  const biz = last.find((r) => r.level === 'business');
  const rmSum = last.filter((r) => r.level === 'rm').reduce((a, r) => a + r.projected_inr, 0);
  assert.ok(Math.abs(rmSum - biz.projected_inr) < 1);
  const st = dm.startingEstimate({ ym: '2026-10', ...f });
  assert.ok(st.estimate_inr > 0);
  assert.ok(Math.abs(st.parts.stable + st.parts.txn + st.parts.enrol - st.estimate_inr) < 1);
  assert.equal(st.by_rm.length, 2);
});

test('no posted month before, or no daily numbers for it: nothing is projected (caller falls back to version 1)', () => {
  const f = fixture();
  assert.equal(dm.startingEstimate({ ym: '2026-07', ...f }), null);
  assert.equal(dm.estimateMonth({ ym: '2026-07', lastDate: '2026-07-03', ...f }), null);
});

test('rain on a day lowers that day, bounded to half', () => {
  const f = fixture();
  const wet = new Map(datesOf('2026-10').map((d) => [d, 1]));
  const dry = dm.startingEstimate({ ym: '2026-10', ...f });
  const w = dm.startingEstimate({ ym: '2026-10', weather: wet, ...f });
  assert.ok(w.estimate_inr < dry.estimate_inr);
  assert.ok(w.parts.txns > dry.parts.txns * 0.5);
});

test('the earned-so-far components add up to the accrued figure', () => {
  const f = fixture();
  for (const d of datesOf('2026-10').filter((x) => x <= '2026-10-09')) { f.biz.set(d, 1000); f.rmTxns.get('R1').set(d, 600); f.rmTxns.get('R2').set(d, 400); f.enrol.set(d, 10); }
  const row = dm.estimateMonth({ ym: '2026-10', lastDate: '2026-10-09', ...f }).find((r) => r.date === '2026-10-09' && r.level === 'business');
  const e = row.parts.earned;
  const sum = e.abm + e.rural + e.dfs + e.txn + e.enrol;
  assert.ok(Math.abs(sum - row.accrued_inr) < 1, `${sum} vs ${row.accrued_inr}`);
  assert.ok(e.txn > 0 && e.days === 9);
});

test('last month not posted yet (SBI posts a month late): the rates come from the latest posted month, the activity level still from last month', () => {
  const f = fixture();
  L['2026-10'] = 'Oct-26'; L['2026-11'] = 'Nov-26';
  // October has daily numbers but SBI has not posted it; November is the running month
  for (const d of datesOf('2026-10')) { const s = new Date(`${d}T00:00:00Z`).getUTCDay() === 0; f.biz.set(d, s ? 400 : 1000); f.rmTxns.get('R1').set(d, (s ? 400 : 1000) * 0.6); f.rmTxns.get('R2').set(d, (s ? 400 : 1000) * 0.4); f.enrol.set(d, 10); }
  for (const d of datesOf('2026-11').slice(0, 5)) { f.biz.set(d, 1000); f.rmTxns.get('R1').set(d, 600); f.rmTxns.get('R2').set(d, 400); f.enrol.set(d, 10); }
  const rows2 = dm.estimateMonth({ ym: '2026-11', lastDate: '2026-11-05', ...f });
  assert.ok(rows2, 'version 2 still runs');
  const b = rows2.filter((r) => r.level === 'business').pop();
  assert.equal(b.parts.rate_month, '2026-09', 'September, the latest posted, gives the rates');
  // September: 10,000 of transaction commission over September's transactions
  const sepT = datesOf('2026-09').reduce((a, d) => a + f.biz.get(d), 0);
  assert.ok(Math.abs(b.parts.per_txn_inr - 10000 / sepT) < 1e-9);
  // the balance part grows two steps (September -> October -> November), not one
  const g = (1030 / 1000 - 1) * dm.DEFAULTS.stableTrend;
  assert.ok(Math.abs(b.parts.abm - 1030 * (1 + g) ** 2) < 1e-6);
  // three months back is too far: no version 2
  const old = new Map([['Aug-26', f.posted.get('Aug-26')]]);
  assert.equal(dm.estimateMonth({ ym: '2026-11', lastDate: '2026-11-05', ...f, posted: old }), null);
  delete L['2026-10']; delete L['2026-11'];
});
