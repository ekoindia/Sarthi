'use strict';

// Standard browser protections, applied to every response.
//  * X-Content-Type-Options / X-Frame-Options / Referrer-Policy / Permissions-Policy: the usual hardening.
//  * Content-Security-Policy-Report-Only: the policy the app is meant to satisfy. REPORT-ONLY on purpose — it shows violations in the
//    browser console without blocking anything; switch CSP_ENFORCE=1 on once a real session has been checked to be clean.
//  * Cache-Control: no-store on /api/ answers, so personal data is never kept by a browser or proxy cache.
//  * The session cookie gets Secure whenever the request arrived over HTTPS (the proxy tells us in X-Forwarded-Proto).
// HSTS is deliberately not set here: it applies to the whole host, so it belongs with whoever runs the proxy.

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", // React sets inline style attributes
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || Boolean(req.socket && req.socket.encrypted);

const secureCookie = (c) => (/;\s*Secure(;|$)/i.test(c) ? c : `${c}; Secure`);

function applySecurityHeaders(req, res, { enforce = process.env.CSP_ENFORCE === '1' } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader(enforce ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only', CSP);
  if (String(req.url || '').split('?')[0].includes('/api/')) res.setHeader('Cache-Control', 'no-store');

  if (isHttps(req)) {
    // any Set-Cookie written later, through setHeader or through writeHead's own headers, is marked Secure
    const fix = (v) => (Array.isArray(v) ? v.map(secureCookie) : v === undefined ? v : secureCookie(String(v)));
    const setHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => setHeader(name, String(name).toLowerCase() === 'set-cookie' ? fix(value) : value);
    const writeHead = res.writeHead.bind(res);
    res.writeHead = (status, a, b) => {
      const headers = typeof a === 'string' ? b : a;
      if (headers && typeof headers === 'object') {
        const copy = Array.isArray(headers) ? headers.slice() : { ...headers };
        if (Array.isArray(copy)) {
          for (let i = 0; i + 1 < copy.length; i += 2) if (String(copy[i]).toLowerCase() === 'set-cookie') copy[i + 1] = fix(copy[i + 1]);
        } else {
          for (const k of Object.keys(copy)) if (k.toLowerCase() === 'set-cookie') copy[k] = fix(copy[k]);
        }
        return typeof a === 'string' ? writeHead(status, a, copy) : writeHead(status, copy);
      }
      return writeHead(status, a, b);
    };
  }
}

module.exports = { applySecurityHeaders, CSP };
