'use strict';

// Dependency-free HTTP adapter for the RM portal — same Node-native req/res style as
// entities/sheetSyncs/http.js:
//   POST /api/v1/rm-accounts/provision
//   GET  /api/v1/rm/call-list
//   GET  /api/v1/rm/revenue
//   GET  /api/v1/rm/plan            (today's target + who to call and what to say)
//   POST /api/v1/rm/plan/outcome    (record the result of a call)
//   POST /api/v1/rm/camp            (record how a camp went: done|skipped, accounts, enrolments, note)

const controller = require('./controller');

const PROVISION_PATH = '/api/v1/rm-accounts/provision';
const CALL_LIST_PATH = '/api/v1/rm/call-list';
const REVENUE_PATH = '/api/v1/rm/revenue';
const ACCOUNTS_PATH = '/api/v1/rm-accounts';
const RESET_PATH = '/api/v1/rm-accounts/reset';
const HISTORY_PATH = '/api/v1/rm/history';
const CSPS_PATH = '/api/v1/rm/csps';
const CSP_PATH = '/api/v1/rm/csp';
const ASK_PATH = '/api/v1/rm/ask';
const PLAN_PATH = '/api/v1/rm/plan';
const OUTCOME_PATH = '/api/v1/rm/plan/outcome';
const CAMP_PATH = '/api/v1/rm/camp';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

function queryToObject(searchParams) {
  const q = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    q[key] = values.length > 1 ? values : values[0];
  }
  return q;
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const ctx = { db, auth: req.auth };
    const readBody = async () => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return {};
      }
    };

    let result;
    if (url.pathname === PROVISION_PATH) {
      if (req.method !== 'POST') {
        result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${PROVISION_PATH}` } } };
      } else {
        result = controller.provisionAccounts(ctx, await readBody());
      }
    } else if (url.pathname === CALL_LIST_PATH) {
      if (req.method !== 'GET') {
        result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${CALL_LIST_PATH}` } } };
      } else {
        result = controller.callList(ctx, queryToObject(url.searchParams));
      }
    } else if (url.pathname === REVENUE_PATH) {
      if (req.method !== 'GET') {
        result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${REVENUE_PATH}` } } };
      } else {
        result = controller.revenue(ctx);
      }
    } else if (url.pathname === ACCOUNTS_PATH) {
      result = req.method === 'GET'
        ? controller.listAccounts(ctx, queryToObject(url.searchParams))
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${ACCOUNTS_PATH}` } } };
    } else if (url.pathname === RESET_PATH) {
      result = req.method === 'POST'
        ? controller.resetPassword(ctx, await readBody())
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${RESET_PATH}` } } };
    } else if (url.pathname === HISTORY_PATH || url.pathname === CSPS_PATH || url.pathname === CSP_PATH) {
      const fn = url.pathname === HISTORY_PATH ? controller.history : url.pathname === CSPS_PATH ? controller.csps : controller.cspDetail;
      result = req.method === 'GET'
        ? fn(ctx, queryToObject(url.searchParams))
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${url.pathname}` } } };
    } else if (url.pathname === ASK_PATH) {
      result = req.method === 'POST'
        ? controller.ask(ctx, await readBody())
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${ASK_PATH}` } } };
    } else if (url.pathname === PLAN_PATH) {
      result = req.method === 'GET'
        ? controller.plan(ctx, queryToObject(url.searchParams))
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${PLAN_PATH}` } } };
    } else if (url.pathname === OUTCOME_PATH) {
      result = req.method === 'POST'
        ? controller.planOutcome(ctx, await readBody())
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${OUTCOME_PATH}` } } };
    } else if (url.pathname === CAMP_PATH) {
      result = req.method === 'POST'
        ? controller.campOutcome(ctx, await readBody())
        : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${CAMP_PATH}` } } };
    } else {
      return false;
    }

    sendJson(res, result.status, result.body);
    return true;
  };
}

module.exports = { createHandler, PROVISION_PATH, CALL_LIST_PATH, REVENUE_PATH };
