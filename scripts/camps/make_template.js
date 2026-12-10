#!/usr/bin/env node
'use strict';
// Writes camp_list_template.xlsx: the shape the camp planner reads. One row per "our CSP -> a nearby CSP or place".
const ExcelJS = require('exceljs');
(async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Nearby CSPs');
  ws.columns = [
    { header: 'Our CSP Code', key: 'a', width: 16 }, { header: 'Nearby CSP Name', key: 'b', width: 26 }, { header: 'Nearby CSP Bank / Company', key: 'c', width: 24 },
    { header: 'Village / Area', key: 'd', width: 24 }, { header: 'Pincode', key: 'e', width: 10 }, { header: 'Distance (km)', key: 'f', width: 12 }, { header: 'Notes', key: 'g', width: 30 },
  ];
  ws.addRow({ a: 'EXAMPLE: our code', b: 'Ram Kumar CSP', c: 'Bank of Baroda / PayNearby', d: 'Rampur', e: '273001', f: 2.5, g: 'haat on Tuesday' });
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00719E' } };
  ws.getRow(2).font = { italic: true, color: { argb: 'FF64748B' } };
  await wb.xlsx.writeFile(process.argv[2] || 'camp_list_template.xlsx');
})();
