'use strict';

// Public surface of the Achievements (ProgressEvent, C2) entity module — mount
// `createHandler(db)` into whatever HTTP server/framework the app-bootstrap track
// wires up.

const db = require('./db');
const repository = require('./repository');
const rollup = require('./rollup');
const validation = require('./validation');
const auth = require('./auth');
const controller = require('./controller');
const http = require('./http');

module.exports = {
  ...db,
  repository,
  rollup,
  validation,
  auth,
  controller,
  ...http,
};
