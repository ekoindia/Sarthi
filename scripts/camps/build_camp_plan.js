#!/usr/bin/env node
'use strict';

// Camp plan: our CSPs hold camps in the area of a nearby CSP (another bank's or company's point) to win that area's customers.
//
// In: either
//   - the verified competitor workbook (sheets "Verified services" + "EKO coverage": every banking point near each of our CSPs, with distance), or
//   - a simple list (camp_list_template.xlsx: Our CSP Code, Nearby CSP Name, Bank/Company, Village/Area, Pincode, Distance km, Notes);
// and TARA's database.
// Out: one Excel file: Summary, one sheet per RM (camp days with the RM's two calls), WhatsApp (one Hindi message per camp, for the day
// before; NOT sent), Counter fights (a rival right next door: win at the counter, no camp), Open ground (no rival CSP within 5 km),
// Not planned (inactive, unverified location, not ours, or no free day).
//
// Picking camp places from the workbook: for each active, verified CSP, other providers' CSP points 0.3 to 5 km away, nearest first,
// at most --sites places per CSP, each at least 1 km from the other or in another PIN.
//
// Default is a dry run: the database is only read. --save also stores the list, the coverage and the camps in TARA (needs migration 0116),
// so the RM plan and the Workspace agent see them.
//
// Usage (on the rack, inside the container):
//   node scripts/camps/build_camp_plan.js --list /tmp/list.xlsx --out /tmp/camp_plan.xlsx [--start 2026-12-10] [--weeks 4]
//        [--per-csp-week 1] [--per-rm-day 10] [--sites 2] [--db /app/data/app.db] [--save --by sumit]

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ExcelJS = require('exceljs');

const ROOT = process.env.TARA_ROOT || path.join(__dirname, '..', '..');
const cal = require(path.join(ROOT, 'src', 'server', 'jobs', 'rmPlan', 'calendar.js'));
const catchment = require(path.join(ROOT, 'src', 'server', 'catchment'));
const BUSINESS = process.env.BUSINESS_ID || 'a93049ea-44dc-405f-972d-c6b8ea6d6cdc';
const NEXT_DOOR_KM = 0.3;
const MAX_KM = 5;

function args() {
  const a = process.argv.slice(2);
  const o = { db: '/app/data/app.db', weeks: 4, perCspWeek: 1, perRmDay: 10, sites: 2, start: null, save: false, by: null };
  for (let i = 0; i < a.length; i++) {
    const k = a[i].replace(/^--/, '');
    if (k === 'save') { o.save = true; continue; }
    const v = a[++i];
    if (k === 'list') o.list = v; else if (k === 'out') o.out = v; else if (k === 'db') o.db = v; else if (k === 'start') o.start = v; else if (k === 'by') o.by = v;
    else if (k === 'weeks') o.weeks = Number(v); else if (k === 'per-csp-week') o.perCspWeek = Number(v); else if (k === 'per-rm-day') o.perRmDay = Number(v); else if (k === 'sites') o.sites = Number(v);
    else throw new Error(`unknown option --${k}`);
  }
  if (!o.list || !o.out) throw new Error('need --list <file.xlsx|csv> and --out <plan.xlsx>');
  if (o.save && !o.by) throw new Error('--save needs --by <your name>');
  return o;
}

const val = (c) => {
  const v = c && c.value;
  if (v == null) return '';
  if (typeof v === 'object') return String(v.text ?? v.result ?? (v.richText ? v.richText.map((r) => r.text).join('') : '')).trim();
  return String(v).trim();
};
const headers = (ws) => { const h = []; ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { h[i] = val(c).toLowerCase(); }); return h; };
const col = (h, re) => h.findIndex((x) => x && re.test(x));

// ---- the verified competitor workbook ----
function fromWorkbook(wb, sitesPerCsp) {
  const cov = wb.getWorksheet('EKO coverage');
  const coverage = new Map();
  if (cov) {
    const h = headers(cov);
    const c = { id: col(h, /^csp id/), district: col(h, /district/), roster: col(h, /roster status/), status: col(h, /catchment status/), pin: col(h, /address pin/),
      v5: col(h, /csps\s*(≤|<=)\s*5/), v20: col(h, /csps\s*(≤|<=)\s*20/), all20: col(h, /all verified services/), nearest: col(h, /nearest verified csp/) };
    cov.eachRow((r, n) => {
      if (n === 1) return;
      const id = val(r.getCell(c.id)).toUpperCase();
      if (!id) return;
      const num = (i) => (i > 0 && val(r.getCell(i)) !== '' ? Number(val(r.getCell(i))) : null);
      coverage.set(id, { id, district: val(r.getCell(c.district)), roster: val(r.getCell(c.roster)), status: val(r.getCell(c.status)), pin: val(r.getCell(c.pin)),
        csps_5km: num(c.v5), csps_20km: num(c.v20), services_20km: num(c.all20), nearest_csp_km: num(c.nearest) });
    });
  }
  const ws = wb.getWorksheet('Verified services');
  const h = headers(ws);
  const c = { id: col(h, /^csp id/), svc: col(h, /service/), code: col(h, /outlet code/), km: col(h, /distance/), bank: col(h, /bank/), where: col(h, /verification|address/) };
  const byCsp = new Map();
  ws.eachRow((r, n) => {
    if (n === 1) return;
    if (!/CSP/i.test(val(r.getCell(c.svc)))) return; // camps go where other CSPs serve; branches and ATMs are not the competition here
    const id = val(r.getCell(c.id)).toUpperCase();
    const km = Number(val(r.getCell(c.km)));
    const where = val(r.getCell(c.where));
    const pin = (where.match(/PIN\s*(\d{6})/i) || [])[1] || '';
    const shop = where.replace(/,?\s*PIN\s*\d{6}.*$/i, '').trim();
    if (!byCsp.has(id)) byCsp.set(id, []);
    byCsp.get(id).push({ our: id, name: shop || `outlet ${val(r.getCell(c.code))}`, org: val(r.getCell(c.bank)), village: shop ? `near ${shop}` : '', pincode: pin, km, outlet: val(r.getCell(c.code)) });
  });
  const rows = []; const nextDoor = []; const skipped = [];
  for (const [id, pts] of byCsp) {
    const cv = coverage.get(id);
    if (cv && /inactive/i.test(cv.roster + cv.status)) { skipped.push({ our: id, reason: 'inactive in the roster' }); continue; }
    if (cv && /hold/i.test(cv.status)) { skipped.push({ our: id, reason: `location not verified (${cv.status})` }); continue; }
    pts.sort((a, b) => a.km - b.km);
    for (const p of pts.filter((p) => p.km < NEXT_DOOR_KM)) nextDoor.push(p);
    const picked = [];
    for (const p of pts) {
      if (p.km < NEXT_DOOR_KM || p.km > MAX_KM) continue;
      if (picked.some((q) => q.pincode === p.pincode && Math.abs(q.km - p.km) < 1)) continue; // another camp place, not the same street
      picked.push(p);
      if (picked.length >= sitesPerCsp) break;
    }
    rows.push(...picked);
  }
  const withSite = new Set(rows.map((r) => r.our));
  const openGround = [...coverage.values()].filter((cv) => !withSite.has(cv.id) && !/inactive|hold/i.test(cv.roster + cv.status));
  return { rows, coverage, nextDoor, openGround, skipped };
}

// ---- the simple list ----
const SIMPLE = { our: [/our.*(csp|code|kiosk)/, /^(csp|kiosk)\s*code$/, /^code$/], name: [/nearby.*name/, /other.*name/, /competitor.*name/], org: [/bank|company|organi[sz]ation/],
  village: [/village|area|location|place|locality/], pincode: [/pin/], km: [/distance|km/], notes: [/note|remark|comment/] };
function fromSimple(ws) {
  const h = headers(ws); const at = {};
  for (const [k, pats] of Object.entries(SIMPLE)) { const i = h.findIndex((x, idx) => x && pats.some((p) => p.test(x)) && !Object.values(at).includes(idx)); if (i > 0) at[k] = i; }
  if (!at.our) throw new Error(`could not find the "Our CSP Code" column; headers seen: ${h.filter(Boolean).join(', ')}`);
  const rows = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const g = (k) => (at[k] ? val(r.getCell(at[k])) : '');
    if (!g('our') || /^example/i.test(g('our'))) return;
    rows.push({ our: g('our'), name: g('name'), org: g('org'), village: g('village'), pincode: g('pincode'), km: Number(String(g('km')).replace(/[^\d.]/g, '')) || null, notes: g('notes') });
  });
  return { rows, coverage: new Map(), nextDoor: [], openGround: [], skipped: [] };
}

async function main() {
  const o = args();
  const wb = new ExcelJS.Workbook();
  if (/\.csv$/i.test(o.list)) await wb.csv.readFile(o.list); else await wb.xlsx.readFile(o.list);
  const input = wb.getWorksheet('Verified services') ? fromWorkbook(wb, o.sites) : fromSimple(wb.worksheets[0]);

  const db = new DatabaseSync(o.db, { readOnly: !o.save });
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const start = o.start || cal.addDays(today, 1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('--start must look like 2026-12-10');
  const opts = { start, weeks: o.weeks, perCspWeek: o.perCspWeek, perRmDay: o.perRmDay };

  const ours = catchment.loadOurs(db, BUSINESS);
  let plan;
  if (o.save) {
    plan = catchment.importAndPlan(db, BUSINESS, input.rows, { by: `script:${o.by}`, ...opts, coverage: [...input.coverage.values()] });
  } else {
    const { sites, notMatched } = catchment.buildSites(ours, input.rows);
    plan = { ...catchment.schedule(sites, { ...opts, holidays: ours.holidays }), notMatched, saved: 0 };
  }
  const { camps, left, days, notMatched } = plan;

  // ---- Excel ----
  const out = new ExcelJS.Workbook();
  out.creator = 'TARA camp planner';
  const style = (ws) => { ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00719E' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const rms = [...new Set(camps.map((c) => c.rm))].sort();
  const weak = new Set(camps.filter((c) => c.group === 'weak').map((c) => c.code));

  const sum = out.addWorksheet('Summary');
  sum.columns = [{ header: 'What', key: 'k', width: 46 }, { header: 'Value', key: 'v', width: 90 }];
  sum.addRows([
    { k: 'Camps planned', v: camps.length },
    { k: 'Our CSPs with a camp', v: `${new Set(camps.map((c) => c.code)).size} (of them weak: ${weak.size})` },
    { k: 'Dates', v: days.length ? `${catchment.fmt(days[0])} to ${catchment.fmt(days[days.length - 1])}, working days only (Sundays and holidays skipped)` : '-' },
    { k: 'Rules', v: `camp places: other providers' CSPs ${NEXT_DOOR_KM} to ${MAX_KM} km away, nearest first, up to ${o.sites} per CSP; at most ${o.perCspWeek} camp per CSP per week, a free day between two, at most ${o.perRmDay} camps per RM per day; weak CSPs first` },
    { k: 'Weak CSP means', v: 'under half the transactions of the typical CSP in the last 30 days, or open fewer than 15 of those days' },
    { k: 'Daily figures used up to', v: ours.last || 'none loaded' },
    ...rms.map((rm) => ({ k: `RM ${rm}`, v: `${camps.filter((c) => c.rm === rm).length} camps, ${new Set(camps.filter((c) => c.rm === rm).map((c) => c.code)).size} CSPs` })),
    { k: 'Counter fights (rival within 300 m)', v: `${new Set(input.nextDoor.map((p) => p.our)).size} of our CSPs: no camp, win at the counter (see sheet)` },
    { k: 'Open ground (no rival CSP 0.3-5 km)', v: `${input.openGround.length} of our CSPs: the area is not worked by others, camp in their own nearby villages (see sheet)` },
    { k: 'Not planned', v: `${notMatched.length + input.skipped.length + left.length} (see sheet; most are second places that did not fit: they go in the next round)` },
    { k: 'Saved in TARA', v: o.save ? `yes: ${plan.saved} places and ${camps.length} camps` : 'no (dry run)' },
    { k: 'Before sending', v: 'Check with SBI/leaders that our CSPs may hold camps in these areas (villages allotted to another SBI CSP). Nothing has been sent.' },
  ]);
  sum.getColumn('v').alignment = { wrapText: true, vertical: 'top' };
  style(sum);

  for (const rm of rms) {
    const ws = out.addWorksheet(rm.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '));
    ws.columns = [
      { header: 'Camp date', key: 'date', width: 12 }, { header: 'Day', key: 'day', width: 5 }, { header: 'CSP code', key: 'code', width: 11 }, { header: 'CSP name', key: 'name', width: 24 },
      { header: 'CSP phone', key: 'phone', width: 15 }, { header: 'DC', key: 'dc', width: 14 }, { header: 'Camp place', key: 'place', width: 34 }, { header: 'PIN', key: 'pin', width: 8 },
      { header: 'Rival there (bank)', key: 'rival', width: 30 }, { header: 'Km', key: 'km', width: 5 }, { header: 'Our CSP now', key: 'standing', width: 42 },
      { header: 'Push at the camp (least done first)', key: 'push', width: 60 }, { header: 'RM: day before', key: 'before', width: 40 }, { header: 'RM: camp evening', key: 'after', width: 40 },
      { header: 'Accounts opened', key: 'r1', width: 9 }, { header: 'Insurance / APY', key: 'r2', width: 9 }, { header: 'Done? (Y/N)', key: 'r3', width: 8 },
    ];
    for (const c of camps.filter((x) => x.rm === rm)) {
      ws.addRow({
        date: catchment.fmt(c.date), day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][cal.dayOfWeek(c.date)], code: c.code, name: c.c.name, phone: c.c.phone, dc: c.c.dc || '',
        place: c.village || c.name, pin: c.pincode, rival: [c.name, c.org && `(${c.org})`].filter(Boolean).join(' '), km: c.km != null ? Number(c.km.toFixed(1)) : '',
        standing: `${c.group === 'weak' ? 'WEAK' : 'ok'}: ${c.why}`, push: c.push.en,
        before: 'Call the CSP: confirm cash, charged device, forms, banner. Tell the DC.', after: 'Call the CSP: accounts, insurance, APY done; note them here.',
      });
    }
    style(ws);
  }

  const wa = out.addWorksheet('WhatsApp');
  wa.columns = [{ header: 'Send on', key: 'send', width: 11 }, { header: 'Camp date', key: 'date', width: 11 }, { header: 'name', key: 'name', width: 24 }, { header: 'phone', key: 'phone', width: 15 },
    { header: 'WhatsApp OK?', key: 'ok', width: 14 }, { header: 'RM', key: 'rm', width: 10 }, { header: 'message', key: 'message', width: 100 }];
  for (const c of camps) {
    let send = cal.addDays(c.date, -1);
    if (cal.dayOfWeek(send) === 0) send = cal.addDays(send, -1); // a Monday camp: the message goes on Saturday
    wa.addRow({ send: catchment.fmt(send), date: catchment.fmt(c.date), name: c.c.name, phone: c.c.phone, ok: c.c.wa ? 'yes' : 'NO: RM calls', rm: c.rm,
      message: catchment.message({ name: c.c.name, shop: c.name, pin: c.pincode, bank: c.org, push: c.push.hi, rm: c.rm, date: c.date }) });
  }
  wa.getColumn('message').alignment = { wrapText: true, vertical: 'top' };
  style(wa);

  const nd = out.addWorksheet('Counter fights');
  nd.columns = [{ header: 'Our CSP', key: 'our', width: 11 }, { header: 'CSP name', key: 'n', width: 24 }, { header: 'RM', key: 'rm', width: 10 }, { header: 'Rival next door', key: 'name', width: 34 },
    { header: 'Bank', key: 'org', width: 24 }, { header: 'Metres', key: 'm', width: 8 }, { header: 'What to do', key: 'do', width: 70 }];
  for (const p of input.nextDoor) {
    const c = ours.csp.get(p.our) || {};
    nd.addRow({ our: p.our, n: c.name || '', rm: c.rm || '', name: p.name, org: p.org, m: Math.round(p.km * 1000), do: 'Same street: win at the counter. Open on time, keep cash and the device ready, offer every scheme; RM checks what the rival offers.' });
  }
  style(nd);

  const og = out.addWorksheet('Open ground');
  og.columns = [{ header: 'Our CSP', key: 'id', width: 11 }, { header: 'CSP name', key: 'n', width: 24 }, { header: 'RM', key: 'rm', width: 10 }, { header: 'District', key: 'district', width: 16 },
    { header: 'PIN', key: 'pin', width: 8 }, { header: 'Verified CSPs ≤5 km', key: 'v5', width: 10 }, { header: 'Nearest CSP km', key: 'near', width: 10 }, { header: 'What to do', key: 'do', width: 70 }];
  for (const cv of input.openGround) {
    const c = ours.csp.get(cv.id) || {};
    og.addRow({ id: cv.id, n: c.name || '', rm: c.rm || '', district: cv.district, pin: cv.pin, v5: cv.csps_5km, near: cv.nearest_csp_km != null ? Number(Number(cv.nearest_csp_km).toFixed(1)) : '',
      do: 'Nobody else serves nearby: camps in the CSP\'s own surrounding villages (panchayat days, SHG meetings, DBT payout days). RM picks the villages with the CSP.' });
  }
  style(og);

  const np = out.addWorksheet('Not planned');
  np.columns = [{ header: 'Our CSP', key: 'our', width: 12 }, { header: 'Place', key: 'place', width: 34 }, { header: 'Why', key: 'reason', width: 50 }];
  for (const r of input.skipped) np.addRow(r);
  for (const r of notMatched) np.addRow({ our: r.our, place: r.village || r.name, reason: r.reason });
  for (const s of left) np.addRow({ our: s.code, place: s.village || s.name, reason: 'no free day in these weeks: run again with more --weeks' });
  style(np);

  await out.xlsx.writeFile(o.out);
  console.log(JSON.stringify({ out: o.out, saved: !!o.save, camps: camps.length, csps: new Set(camps.map((c) => c.code)).size, weak: weak.size, rms: Object.fromEntries(rms.map((rm) => [rm, camps.filter((c) => c.rm === rm).length])),
    counter_fights: new Set(input.nextDoor.map((p) => p.our)).size, open_ground: input.openGround.length, not_planned: notMatched.length + input.skipped.length + left.length, from: days[0], to: days[days.length - 1], daily_up_to: ours.last }));
}

main().catch((e) => { console.error('camp plan failed:', e.message); process.exit(1); });
