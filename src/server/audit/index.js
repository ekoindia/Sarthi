'use strict';

// Public surface of the audit-trail module (docs/architecture/audit-trail-architecture.md §2).
//
// For the READ path, mount `createHandler(db)` into the app HTTP server beside the other
// resource handlers (it matches only GET /api/v1/audit-log; every other verb -> 405).
//
// For the WRITE (capture) path, the users repository imports `append` and calls it INSIDE
// its own create/changeStatus transaction, so the audit row commits atomically with the
// mutation it records. `append` is the single choke point for every audit write — there is
// intentionally no update/delete writer exported anywhere.

const repository = require('./repository');
const auth = require('./auth');
const controller = require('./controller');
const http = require('./http');
const enums = require('./enums');

module.exports = {
  // read path
  createHandler: http.createHandler,
  BASE_PATH: http.BASE_PATH,
  controller,
  // write (capture) path — the only writer, callable inside a caller's transaction
  append: repository.append,
  // building blocks (also handy for tests / a future capture wiring)
  repository,
  auth,
  enums,
};
