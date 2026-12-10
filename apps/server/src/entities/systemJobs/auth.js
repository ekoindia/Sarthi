'use strict';

// Same shape as entities/sheetSyncs/auth.js. There is no business scoping
// here — both jobs are platform-wide (Agent Sweep and Insights run across
// every Business), so the only question is operator-or-not.

function isOperator(auth) {
  return auth?.role === 'operator';
}

module.exports = { isOperator };
