'use strict';

const repository = require('./repository');
const controller = require('./controller');
const http = require('./http');

module.exports = {
  repository,
  controller,
  ...http,
};
