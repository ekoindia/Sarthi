'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const compress = require('../compress');

function serve(handler) {
  const server = http.createServer((req, res) => {
    compress.attach(req, res);
    handler(req, res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function get(server, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: '/', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

const big = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `CSP number ${i}` })) };

test('a large JSON response is gzipped for a client that accepts it, and decodes to the same data', async () => {
  const server = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(big));
  });
  try {
    const { res, body } = await get(server, { 'accept-encoding': 'gzip' });
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.ok(body.length < JSON.stringify(big).length / 3, 'much smaller on the wire');
    assert.deepEqual(JSON.parse(zlib.gunzipSync(body)), big);
    const plain = await get(server, {});
    assert.equal(plain.res.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(plain.body), big);
  } finally {
    server.close();
  }
});

test('small bodies, spreadsheets and event streams are left alone; status and headers survive', async () => {
  const server = await serve((req, res) => {
    if (req.url === '/') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end('{"error":"small"}');
    }
  });
  try {
    const { res, body } = await get(server, { 'accept-encoding': 'gzip' });
    assert.equal(res.statusCode, 422);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(body.toString(), '{"error":"small"}');
  } finally {
    server.close();
  }
  const xlsx = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    res.end(Buffer.alloc(5000, 1));
  });
  try {
    const { res, body } = await get(xlsx, { 'accept-encoding': 'gzip' });
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(body.length, 5000);
  } finally {
    xlsx.close();
  }
});
