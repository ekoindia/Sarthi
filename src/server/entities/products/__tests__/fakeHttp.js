'use strict';

// A minimal Express-shaped router/req/res fake, just enough to exercise routes.js
// without an npm dependency (this app has no package.json yet). Supports :param
// segments, which is all routes.js needs.

function matchPath(pattern, actual) {
  const patternParts = pattern.split('/').filter(Boolean);
  const actualParts = actual.split('/').filter(Boolean);
  if (patternParts.length !== actualParts.length) return null;
  const params = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const p = patternParts[i];
    const a = actualParts[i];
    if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(a);
    else if (p !== a) return null;
  }
  return params;
}

function createFakeRouter() {
  const routes = [];
  const router = {};
  for (const method of ['get', 'post', 'patch', 'delete']) {
    router[method] = (path, handler) => routes.push({ method, path, handler });
  }

  router.request = async (method, fullPath, { query = {}, body, auth, headers = {}, file } = {}) => {
    const [path, qs] = fullPath.split('?');
    const mergedQuery = { ...query };
    if (qs) {
      for (const pair of qs.split('&')) {
        const [k, v] = pair.split('=');
        mergedQuery[decodeURIComponent(k)] = decodeURIComponent(v || '');
      }
    }
    for (const r of routes) {
      if (r.method !== method) continue;
      const params = matchPath(r.path, path);
      if (!params) continue;
      const req = {
        params,
        query: mergedQuery,
        body,
        auth,
        file,
        headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
        get(name) {
          return this.headers[name.toLowerCase()];
        },
      };
      const res = createFakeRes();
      await r.handler(req, res);
      return res;
    }
    throw new Error(`no route matches ${method.toUpperCase()} ${path}`);
  };

  return router;
}

function createFakeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  return res;
}

module.exports = { createFakeRouter };
