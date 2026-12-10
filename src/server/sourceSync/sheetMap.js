'use strict';

// Maps the full Calling Sheet snapshot (csp_sheet_snapshot, one JSON blob per CSP) into structured tables:
// sheet_csp (contacts, hierarchy, infrastructure, status), sheet_call_log (the daily calling log) and sheet_person (the directory).

const COLS = {
  csp_name: 'CSP Name',
  email: 'CSP Mail ID', mobile: 'CSP Mobile number', alt_mobile: 'Alternative Mobile Number', gender: 'Gender', category: 'CSP Category', population: 'Population',
  terminal_status: 'Terminal Status', full_address: 'Full Address',
  rm_name: 'Relationship Manager', rm_email: 'Email of RM', rm_mobile: 'Mobile No Of RM',
  dc_name: 'District Coordinator', dc_email: 'Email ID DC', dc_mobile: 'Mobile Number DC',
  ao_name: 'AO', ao_email: 'AO Email ID',
  branch_code: 'Branch Code', branch_name: 'Branch Name', branch_email: 'Branch Email',
  rbo: 'RBO', rbo_email: 'RBO Email', circle: 'Circle (LHO)', lho_email: 'LHO mail ID', circle_head_email: 'Circle Head Email', district: 'District', state: 'State',
  matm_status: 'mATM Status (Yes/No)', passbook_printer_status: 'Passbook Printer Status', gps_dongle_status: 'GPS Dongle Status',
  message: 'Message', priority: 'Priority', status: 'Status', remarks: 'Remarks', terminal_remarks: 'Terminal Remarks', last_login_date: 'Last login date',
};
const NUMS = { total_accounts: 'Total Accounts', total_balance: 'Total Balance', avg_balance: 'Avg Balance', amount_to_deposit: 'Amount to be deposited (for eligiblity/higher slab)' };
const CALL = /^(\d\d)\/(\d\d)\/(\d{4}) :: (Calling Status|Call Type|Calling Count|Calling Owner|Calling Remarks)$/;
const FIELD = { 'Calling Status': 'status', 'Call Type': 'call_type', 'Calling Count': 'call_count', 'Calling Owner': 'owner', 'Calling Remarks': 'remarks' };
const PEOPLE = [['RM', 'rm_name', 'rm_email', 'rm_mobile'], ['DC', 'dc_name', 'dc_email', 'dc_mobile'], ['AO', 'ao_name', 'ao_email', null], ['Branch', 'branch_name', 'branch_email', null], ['RBO', 'rbo', 'rbo_email', null], ['Circle', 'circle', 'circle_head_email', null]];

const text = (v) => { if (v === undefined || v === null) return null; const s = String(v).trim(); return s === '' ? null : s; };
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };

function mapSheet(db, businessId, { nowMs = Date.now() } = {}) {
  let rows;
  try { rows = db.prepare('SELECT external_ref, data FROM csp_sheet_snapshot WHERE business_id = ?').all(businessId); } catch { return { mapped: 0, calls: 0, people: 0 }; }
  if (!rows.length) return { mapped: 0, calls: 0, people: 0 };
  const names = Object.keys(COLS); const numNames = Object.keys(NUMS);
  const insCsp = db.prepare(`INSERT INTO sheet_csp (business_id, code, ${names.join(', ')}, ${numNames.join(', ')}, extra, synced_at) VALUES (${Array(2 + names.length + numNames.length + 2).fill('?').join(', ')})`);
  const insCall = db.prepare('INSERT OR REPLACE INTO sheet_call_log (business_id, code, call_date, status, call_type, call_count, owner, remarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const insPerson = db.prepare('INSERT INTO sheet_person (business_id, role, name, email, mobile, csp_count, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const people = new Map(); let calls = 0;
  db.exec('SAVEPOINT sheet_map'); // a savepoint, so it also works when the caller is already inside a transaction
  try {
    for (const t of ['sheet_csp', 'sheet_call_log', 'sheet_person']) db.prepare(`DELETE FROM ${t} WHERE business_id = ?`).run(businessId);
    for (const r of rows) {
      const d = JSON.parse(r.data);
      const v = {}; for (const [k, h] of Object.entries(COLS)) v[k] = text(d[h]);
      const known = new Set(Object.values(COLS).concat(Object.values(NUMS)));
      const extra = {}; for (const [h, val] of Object.entries(d)) if (!known.has(h) && !CALL.test(h)) extra[h] = val;
      insCsp.run(businessId, r.external_ref, ...names.map((k) => v[k]), ...numNames.map((k) => num(d[NUMS[k]])), JSON.stringify(extra), nowMs);
      const byDay = new Map();
      for (const [h, val] of Object.entries(d)) {
        const m = CALL.exec(h); if (!m) continue;
        const day = `${m[3]}-${m[2]}-${m[1]}`; const o = byDay.get(day) || {}; o[FIELD[m[4]]] = val; byDay.set(day, o);
      }
      for (const [day, o] of byDay) { insCall.run(businessId, r.external_ref, day, text(o.status), text(o.call_type), num(o.call_count), text(o.owner), text(o.remarks)); calls += 1; }
      for (const [role, n, e, mo] of PEOPLE) {
        if (!v[n]) continue;
        const key = `${role}|${v[n]}`; const p = people.get(key) || { role, name: v[n], email: null, mobile: null, n: 0 };
        p.n += 1; p.email = p.email || v[e]; if (mo) p.mobile = p.mobile || v[mo]; people.set(key, p);
      }
    }
    for (const p of people.values()) insPerson.run(businessId, p.role, p.name, p.email, p.mobile, p.n, nowMs);
    db.exec('RELEASE sheet_map');
  } catch (e) { try { db.exec('ROLLBACK TO sheet_map'); db.exec('RELEASE sheet_map'); } catch { /* done */ } throw e; }
  return { mapped: rows.length, calls, people: people.size };
}

// A snapshot taken before these tables existed is mapped the first time anyone asks.
function ensureMapped(db, businessId) {
  try {
    if (db.prepare('SELECT 1 FROM sheet_csp WHERE business_id = ? LIMIT 1').get(businessId)) return;
    if (db.prepare('SELECT 1 FROM csp_sheet_snapshot WHERE business_id = ? LIMIT 1').get(businessId)) mapSheet(db, businessId);
  } catch { /* tables not migrated yet */ }
}

// The same records the agents used to parse out of the snapshot JSON (keyed by the sheet's own headers), but read from sheet_csp.
const HEADER_OF = { ...COLS, ...NUMS };
function asRecords(db, businessId, { onlyUnlinked = false } = {}) {
  ensureMapped(db, businessId);
  const rows = db.prepare(`SELECT s.* FROM sheet_csp s WHERE s.business_id = ?${onlyUnlinked ? ' AND NOT EXISTS (SELECT 1 FROM micro_entrepreneur m WHERE m.business_id = s.business_id AND m.external_ref = s.code AND m.deleted_at IS NULL)' : ''}`).all(businessId);
  return rows.map((r) => {
    const d = {};
    try { Object.assign(d, JSON.parse(r.extra || '{}')); } catch { /* none */ }
    for (const [col, header] of Object.entries(HEADER_OF)) if (r[col] !== null && r[col] !== undefined && r[col] !== '') d[header] = r[col];
    return { ref: r.code, d };
  });
}

/** Calls the sheet records on one day, by CSP code: { status, call_type, call_count, owner, remarks }. */
function callsOn(db, businessId, date) {
  ensureMapped(db, businessId);
  const out = new Map();
  try {
    for (const r of db.prepare('SELECT code, status, call_type, call_count, owner, remarks FROM sheet_call_log WHERE business_id = ? AND call_date = ?').all(businessId, date)) out.set(r.code, r);
  } catch { /* table not migrated yet */ }
  return out;
}

/** Every CSP's calling log in one read: Map code -> [{ call_date, status, call_type, call_count, owner, remarks }] newest first. */
function callMap(db, businessId) {
  ensureMapped(db, businessId);
  const out = new Map();
  try {
    for (const r of db.prepare('SELECT code, call_date, status, call_type, call_count, owner, remarks FROM sheet_call_log WHERE business_id = ? ORDER BY call_date DESC').all(businessId)) {
      if (!out.has(r.code)) out.set(r.code, []);
      out.get(r.code).push(r);
    }
  } catch { /* table not migrated yet */ }
  return out;
}

/** The sheet's calling log for one CSP, newest first. */
function callHistory(db, businessId, code) {
  ensureMapped(db, businessId);
  try { return db.prepare('SELECT call_date, status, call_type, call_count, owner, remarks FROM sheet_call_log WHERE business_id = ? AND code = ? ORDER BY call_date DESC').all(businessId, code); } catch { return []; }
}

/** One CSP's record, keyed by the sheet's headers (everything the sheet holds for them). */
function recordOf(db, businessId, code) {
  ensureMapped(db, businessId);
  const r = db.prepare('SELECT * FROM sheet_csp WHERE business_id = ? AND code = ?').get(businessId, code);
  if (!r) return null;
  const d = {};
  try { Object.assign(d, JSON.parse(r.extra || '{}')); } catch { /* none */ }
  for (const [col, header] of Object.entries(HEADER_OF)) if (r[col] !== null && r[col] !== undefined && r[col] !== '') d[header] = r[col];
  return { data: d, synced_at: r.synced_at };
}

module.exports = { mapSheet, asRecords, callsOn, callHistory, callMap, recordOf };
