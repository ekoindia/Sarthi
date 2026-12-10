'use strict';

// TARA's own copy of the SBI database (the src_* tables), presented under the table names the agents already use
// (csp_master, daily_ftd, bc_products, ...), so the daily agents read TARA's database instead of the mirrored file.
// Each business gets its own set of views, so a business only ever sees its own rows.
// Until a business has been synced once, this falls back to the mirrored file.

const { openSource } = require('../jobs/opsWatchdog/runner');

const MAP = {
  csp_master: ['src_csp', 'code, name, category, rm_name, district, branch_code, branch_name, state, mobile, circle, synced_at AS updated_at'],
  daily_ftd: ['src_daily', 'code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm'],
  monthly_targets: ['src_month_target', 'code, month, pmjjby, pmsby, pmjdy, apy, passbook, rd, fd, matm, comm_target, NULL AS updated_at'],
  monthly_achievements: ['src_month_actual', 'code, month, pmjjby, pmsby, pmjdy, apy, passbook, rd, fd, matm, txn_count, txn_gtv, NULL AS commission, NULL AS updated_at'],
  bc_products: ['src_bc_product', 'code, month, product, txns, commission, NULL AS updated_at'],
  bc_payment: ['src_bc_payment', 'month, code, total_comm, payable_to_csp, csp_paid, penalty, pay_issue'],
};
const NAME = new RegExp('\\b(' + Object.keys(MAP).join('|') + ')\\b', 'g');

function hasCopy(db, businessId) {
  try { return db.prepare('SELECT 1 FROM src_csp WHERE business_id = ? LIMIT 1').get(businessId) !== undefined; } catch { return false; }
}

function mappedSource(db, businessId, { fallback = openSource } = {}) {
  if (!businessId || !hasCopy(db, businessId)) return fallback();
  const tag = `m_${String(businessId).replace(/[^A-Za-z0-9]/g, '_')}_`;
  const safeId = String(businessId).replace(/'/g, "''");
  for (const [name, [table, cols]] of Object.entries(MAP)) {
    db.exec(`CREATE TEMP VIEW IF NOT EXISTS ${tag}${name} AS SELECT ${cols} FROM ${table} WHERE business_id = '${safeId}'`);
  }
  const sourceDb = {
    prepare: (sql) => db.prepare(String(sql).replace(NAME, (n) => tag + n)),
    exec: (sql) => db.exec(String(sql).replace(NAME, (n) => tag + n)),
    close() { /* the app's own connection stays open */ },
  };
  return { sourceDb, sourceMeta: { path: 'TARA database (daily sync)', mapped: true } };
}

module.exports = { mappedSource, MAP };
