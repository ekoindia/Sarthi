'use strict';

// Response compression for the API. Large JSON (dashboards, CSP lists) travelled uncompressed, so
// every click paid for the full size over the network. This wraps res.writeHead/write/end for
// compressible types (JSON, text, JS, SVG) when the client accepts gzip, and compresses bodies of
// 1 KB or more. Everything else (spreadsheets, event streams, small bodies, 204/304, HEAD)
// passes through untouched.

const zlib = require('node:zlib');

const MIN_BYTES = 1024;
const COMPRESSIBLE = /json|javascript|text\/(?!event-stream)|svg/i;

function toBuffer(chunk, encoding) {
  if (chunk === undefined || chunk === null) return null;
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
}

function attach(req, res) {
  if (!/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) return;
  if (req.method === 'HEAD') return;

  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  let held = null; // { status, headers } while we may still compress this response
  const chunks = [];

  res.writeHead = function writeHead(status, reason, headers) {
    if (reason && typeof reason === 'object') {
      headers = reason;
      reason = undefined;
    }
    const h = headers || {};
    const get = (name) => {
      const k = Object.keys(h).find((x) => x.toLowerCase() === name);
      return k ? h[k] : res.getHeader(name);
    };
    const type = String(get('content-type') || '');
    if (COMPRESSIBLE.test(type) && !get('content-encoding') && !get('content-length') && status !== 204 && status !== 304 && status >= 200) {
      held = { status, headers: h };
      return res;
    }
    return reason !== undefined ? origWriteHead(status, reason, headers) : origWriteHead(status, headers);
  };

  res.write = function write(chunk, encoding, cb) {
    if (!held) return origWrite(chunk, encoding, cb);
    const b = toBuffer(chunk, encoding);
    if (b) chunks.push(b);
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };

  res.end = function end(chunk, encoding, cb) {
    if (!held) return origEnd(chunk, encoding, cb);
    const b = toBuffer(typeof chunk === 'function' ? null : chunk, encoding);
    if (b) chunks.push(b);
    const body = Buffer.concat(chunks);
    const { status, headers } = held;
    held = null;
    const done = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;
    if (body.length >= MIN_BYTES) {
      const gz = zlib.gzipSync(body, { level: 5 });
      origWriteHead(status, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length, Vary: 'Accept-Encoding' });
      return origEnd(gz, done);
    }
    origWriteHead(status, headers);
    return origEnd(body, done);
  };
}

module.exports = { attach };
