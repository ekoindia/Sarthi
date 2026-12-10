'use strict';

// Where to grow: the expansion agent. From the bank's own monthly reports (src_bc_payment, src_month_actual) and the district positions TARA already holds (area_place: latitude, longitude),
// it works out, for every district where Eko has CSPs, how much a CSP there really earns and how many are active, and then says where adding CSPs is most likely to pay.
//   PROVEN   = a district whose CSPs earn clearly more than the typical CSP and mostly work (active share high), with enough CSPs (>= MIN_CSPS) that it is not luck.
//   ADD HERE = a proven district that is still thin (few CSPs for what each one earns): more CSPs there should earn like the ones already there.
//   NEAR     = a district within NEAR_KM of a proven one that has few CSPs: the same market, not yet worked.
// What it does NOT know: how many people live in a district, how many banks and competitors are there. Those need outside data (census, branch lists, competitor sites); the answer says so
// and does not guess. Everything else is a count from TARA's own tables.

const MIN_CSPS = 5;
const NEAR_KM = 120;
const THIN_CSPS = 4;

const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rad = (d) => (d * Math.PI) / 180;
function km(a, b) {
  const x = rad(b.lon - a.lon) * Math.cos(rad((a.lat + b.lat) / 2));
  const y = rad(b.lat - a.lat);
  return Math.sqrt(x * x + y * y) * 6371;
}
const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function build(db, businessId) {
  // months are labelled like "Oct-26": the latest is found by date, not by the order the rows were loaded in
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const monthKey = (m) => { const [a, b] = String(m).split('-'); return (Number(b) || 0) * 100 + (MON[a] || 0); };
  const months = safe(() => db.prepare('SELECT DISTINCT month FROM src_bc_payment WHERE business_id = ?').all(businessId).map((r) => r.month), []);
  const month = months.sort((x, y) => monthKey(y) - monthKey(x))[0] || null;
  if (!month) return { month: null, districts: [], add_here: [], near: [], note: 'No commission month is loaded yet.' };
  const rows = safe(() => db.prepare(`
    SELECT c.district AS district, c.state AS state, c.code AS code, COALESCE(p.total_comm, 0) AS comm
    FROM src_csp c LEFT JOIN src_bc_payment p ON p.business_id = c.business_id AND p.code = c.code AND p.month = ?
    WHERE c.business_id = ? AND c.district IS NOT NULL AND c.district <> ''`).all(month, businessId), []);
  // active = made at least one transaction in the last 30 days of the daily file
  const act = new Map(safe(() => db.prepare("SELECT code, SUM(txn_count) AS t FROM src_daily WHERE business_id = ? AND date > date((SELECT MAX(date) FROM src_daily WHERE business_id = ?), '-30 day') GROUP BY code").all(businessId, businessId), []).map((r) => [r.code, r.t]));
  const pos = new Map(safe(() => db.prepare('SELECT district, state, lat, lon FROM area_place WHERE business_id = ?').all(businessId), []).map((p) => [`${p.district}|${p.state}`, p]));

  const by = new Map();
  for (const r of rows) {
    const k = `${r.district}|${r.state}`;
    if (!by.has(k)) by.set(k, { district: r.district, state: r.state, csps: 0, comm: 0, active: 0 });
    const d = by.get(k);
    d.csps += 1;
    d.comm += r.comm;
    if ((act.get(r.code) || 0) > 0) d.active += 1;
  }
  const districts = [...by.values()].map((d) => ({ ...d, per_csp: d.comm / d.csps, active_share: d.active / d.csps, pos: pos.get(`${d.district}|${d.state}`) || null }));
  const typical = median(districts.flatMap((d) => Array(d.csps).fill(d.per_csp)));
  const typicalActive = median(districts.flatMap((d) => Array(d.csps).fill(d.active_share)));

  const proven = districts.filter((d) => d.csps >= MIN_CSPS && d.per_csp > typical * 1.1 && d.active_share >= typicalActive).sort((a, b) => b.per_csp - a.per_csp);
  const add_here = proven.filter((d) => d.csps <= Math.max(MIN_CSPS + 3, 12)).slice(0, 8).map((d) => ({
    district: d.district, state: d.state, csps: d.csps, per_csp: d.per_csp, active_share: d.active_share,
    why: `${d.csps} CSPs here earn ${inr(d.per_csp)} each a month, ${Math.round((d.per_csp / typical - 1) * 100)}% above the typical ${inr(typical)}, and ${Math.round(d.active_share * 100)}% are active. More CSPs here should earn like these.`,
  }));
  const near = [];
  for (const d of districts.filter((x) => x.csps <= THIN_CSPS && x.pos)) {
    const hit = proven.filter((p) => p.pos).map((p) => ({ p, km: km(d.pos, p.pos) })).filter((x) => x.km <= NEAR_KM).sort((a, b) => a.km - b.km)[0];
    if (hit) near.push({ district: d.district, state: d.state, csps: d.csps, near: hit.p.district, km: Math.round(hit.km), why: `Only ${d.csps} CSP${d.csps === 1 ? '' : 's'} here, ${Math.round(hit.km)} km from ${hit.p.district}, where a CSP earns ${inr(hit.p.per_csp)} a month.` });
  }
  near.sort((a, b) => a.km - b.km);
  return {
    month, typical_per_csp: typical, districts: districts.length, proven: proven.length, add_here, near: near.slice(0, 8),
    note: 'This ranks districts by what Eko CSPs there already earn. It does not know how many people live there, how many bank branches or competitors there are: those need outside data, so no new district is named here.',
  };
}

module.exports = { build, km };
