'use strict';

// Public surface of the Jobs entity module — mount `createHandler(db)` the same
// way every other entity module is mounted in app.js.

const db = require('./db');
const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const controller = require('./controller');
const http = require('./http');
const enums = require('./enums');

module.exports = {
  ...db,
  repository,
  validation,
  auth,
  controller,
  enums,
  ...http,
};
