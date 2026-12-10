'use strict';

// Public surface of the micro-entrepreneurs entity track: the full CRUD HTTP surface
// for docs/specs/api-contract.md §2 (`/api/v1/micro-entrepreneurs`). Everything under domain/
// is an implementation detail reached through here.
//
// Wiring in the real app (when a server/app-shell exists): mount
// `createRequestHandler(getDb())` at `/api/v1/micro-entrepreneurs` (or call it directly
// as a standalone http.Server request listener, as this track's own tests do).

const { getDb, closeDb } = require('./db');
const { createRequestHandler, DEFAULT_PREFIX } = require('./router');
const handlers = require('./handlers');
const repository = require('./repository');
const auth = require('./auth');
const enums = require('./domain/enums');

module.exports = {
  getDb,
  closeDb,
  createRequestHandler,
  ROUTE_PREFIX: DEFAULT_PREFIX,
  handlers,
  repository,
  auth,
  enums,
};
