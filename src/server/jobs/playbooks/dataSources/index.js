'use strict';

// Data-source registry: every source exposes the same
// `fetch(config, ctx) -> Promise<Array<Record<string, any>>>` shape. Adding a third
// source type later is a one-file addition here — no other module needs to change.

const internalSource = require('./internalSource');
const googleSheetSource = require('./googleSheetSource');

const SOURCES = {
  internal: internalSource,
  google_sheet: googleSheetSource,
};

async function fetchRows(dataSource, ctx) {
  const source = SOURCES[dataSource.type];
  if (!source) throw new Error(`Unknown data source type '${dataSource.type}'`);
  return source.fetch(dataSource, ctx);
}

module.exports = { fetchRows, SOURCES };
