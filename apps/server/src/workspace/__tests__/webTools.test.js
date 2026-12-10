'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const web = require('../webTools');

const pub = async () => [{ address: '93.184.216.34' }];
const resp = (status, headers, body) => ({ status, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => body, body: null });

test('private, loopback, metadata and non-web addresses are refused', async () => {
  for (const u of ['http://127.0.0.1/x', 'http://localhost/x', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://example.com/', 'https://user:pw@example.com/']) {
    await assert.rejects(() => web.checkUrl(u, async (h) => (h === 'localhost' ? [{ address: '127.0.0.1' }] : [{ address: '93.184.216.34' }])), undefined, u);
  }
  assert.ok(await web.checkUrl('https://example.com/a', pub));
});

test('a page is read as text; a redirect to a private address is stopped; a file is declined', async () => {
  const ok = await web.readPage('https://example.com/a', { lookup: pub, fetchFn: async () => resp(200, { 'content-type': 'text/html' }, '<html><head><title>Hello</title></head><body><script>x()</script><p>One &amp; two</p></body></html>') });
  assert.equal(ok.title, 'Hello');
  assert.match(ok.text, /One & two/);
  assert.doesNotMatch(ok.text, /x\(\)/);
  const look = async (h) => (h === 'evil.test' ? [{ address: '10.1.1.1' }] : [{ address: '93.184.216.34' }]);
  await assert.rejects(() => web.readPage('https://example.com/r', { lookup: look, fetchFn: async () => resp(302, { location: 'http://evil.test/in' }, '') }), /not on the public web/);
  await assert.rejects(() => web.readPage('https://example.com/f.pdf', { lookup: pub, fetchFn: async () => resp(200, { 'content-type': 'application/pdf' }, '') }), /not a page that can be read/);
});

test('search needs the CLI and returns its answer', async () => {
  await assert.rejects(() => web.search('bank strike', null), /Claude CLI/);
  const r = await web.search('bank strike november', async () => 'No strike found. https://example.com');
  assert.match(r.answer, /No strike/);
});

test('both tools are offered, with and without a business', () => {
  const tools = require('../tools');
  const names = (t) => t.map((x) => x.name);
  assert.ok(names(tools.toolDefs({ role: 'operator' }, { business_id: null })).includes('read_web_page'));
  assert.ok(names(tools.toolDefs({ role: 'operator' }, { business_id: 'b1' }, 'ask')).includes('search_web'));
});
