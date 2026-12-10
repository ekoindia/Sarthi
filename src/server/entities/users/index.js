'use strict';

// Public surface of the Auth/Users module — the credential-verified session layer
// (docs/specs/auth-session-contract.md, docs/architecture/server-auth-design.md).
//
// The app-bootstrap track mounts `createHandler(db)` (POST /api/v1/login,
// GET /api/v1/session, POST /api/v1/logout). The seed track uses `repository.create`
// + `password.hash` to write the sample login rows (docs/runbooks/first-run-seed.md §6 item 2).

const repository = require('./repository');
const password = require('./password');
const controller = require('./controller');
const adminAuth = require('./adminAuth');
const adminController = require('./adminController');
const http = require('./http');

module.exports = {
  repository,
  password,
  controller,
  adminAuth,
  adminController,
  ...http, // createHandler, ROUTES, ADMIN_BASE
};
