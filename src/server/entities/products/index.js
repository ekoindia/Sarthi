'use strict';

// Public surface of the Products/Activities CRUD track.

const { registerProductRoutes } = require('./routes');
const service = require('./service');
const repository = require('./repository');
const importRepository = require('./importRepository');
const db = require('./db');
const enums = require('./domain/enums');
const validation = require('./domain/validation');

module.exports = {
  registerProductRoutes,
  service,
  repository,
  importRepository,
  db,
  enums,
  validation,
};
