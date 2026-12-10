'use strict';

// Adapts the Products/Activities track (which registers Express-shaped routes via
// registerProductRoutes(router, { getDb })) onto Node's native http, with no Express
// dependency. Builds a tiny router that records (method, path-pattern) → handler and,
// per request, wraps native req/res in the minimal Express surface the track uses
// (req.query/params/body/auth/get, res.status().json()/set()/end()).

const { registerProductRoutes } = require('./entities/products');

const MOUNT = '/api/v1';

function compilePattern(pattern) {
  const names = [];
  const regexSrc = pattern.replace(/:[A-Za-z_]+/g, (m) => {
    names.push(m.slice(1));
    return '([^/]+)';
  });
  return { re: new RegExp('^' + regexSrc + '$'), names };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method !== 'POST' && req.method !== 'PATCH' && req.method !== 'PUT') return resolve(undefined);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createProductsHandler(db) {
  const routes = [];
  const router = {};
  for (const method of ['get', 'post', 'patch', 'delete']) {
    router[method] = (path, fn) => routes.push({ method: method.toUpperCase(), ...compilePattern(path), fn });
  }
  registerProductRoutes(router, { getDb: () => db });

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(MOUNT + '/')) return false;
    const local = url.pathname.slice(MOUNT.length); // e.g. /products-activities/123
    if (!local.startsWith('/products-activities') && !local.startsWith('/imports')) return false;

    const route = routes.find((r) => r.method === req.method && r.re.test(local));
    if (!route) return false;

    const m = local.match(route.re);
    const params = {};
    route.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));

    const query = {};
    for (const key of new Set(url.searchParams.keys())) {
      const vals = url.searchParams.getAll(key);
      query[key] = vals.length > 1 ? vals : vals[0];
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      res.writeHead(err.statusCode || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'bad_request', message: err.message } }));
      return true;
    }

    const exReq = {
      method: req.method,
      query,
      params,
      body,
      auth: req.auth,
      headers: req.headers,
      get: (name) => req.headers[String(name).toLowerCase()],
      file: undefined, // multipart bulk-upload is out of scope for the assembled server
    };

    let statusCode = 200;
    const headers = {};
    const exRes = {
      status(c) {
        statusCode = c;
        return exRes;
      },
      set(k, v) {
        headers[k] = v;
        return exRes;
      },
      json(obj) {
        res.writeHead(statusCode, Object.assign({ 'Content-Type': 'application/json' }, headers));
        res.end(JSON.stringify(obj));
      },
      end() {
        res.writeHead(statusCode, headers);
        res.end();
      },
    };

    await Promise.resolve()
      .then(() => route.fn(exReq, exRes))
      .catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'internal_error', message: err.message } }));
        }
      });
    return true;
  };
}

module.exports = { createProductsHandler, MOUNT };
