'use strict';

// Auth-scope rule for the Settings → LLM Provider resource
// (docs/architecture/llm-provider-architecture.md §6.1): platform LLM config is platform infra,
// not per-business, so it is operator-only — a `business_admin` gets 403 from every
// endpoint here and the tab is hidden client-side.
//
// This module does NOT authenticate — it assumes an upstream session layer (owned
// by another track) has already resolved the caller and attached the result as
// `req.auth = { role, businessId, userId }` before delegating to this module's router.

function isOperator(auth) {
  return auth?.role === 'operator';
}

module.exports = { isOperator };
