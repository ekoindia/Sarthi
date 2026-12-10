'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const areaWatch = require('..');
const weather = require('../weather');
const news = require('../news');
const { createScheduler } = require('../scheduler');

// Friday 30 Oct 2026, 08:35 IST
const NOW = Date.parse('2026-10-30T03:05:00Z');
const TODAY = '2026-10-30';

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const node = db.prepare("INSERT INTO org_node (id, business_id, level, key, name, parent_id, status, csp_count, active_count, synced_at) VALUES (?, ?, ?, ?, ?, NULL, 'active', 0, 0, 1)");
  const state = (name) => { const id = crypto.randomUUID(); node.run(id, businessId, 'state', name, name); return id; };
  const district = (name) => { const id = crypto.randomUUID(); node.run(id, businessId, 'district', name, name); return id; };
  const bihar = state('Bihar'); const delhi = state('Nct Of Delhi');
  const patna = district('Patna'); const sirsa = district('Sirsa'); const newDelhi = district('New Delhi');
  const haryana = state('Haryana');
  const put = (code, d, s) => {
    const me = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${code}`, phone_e164: `+9190000${code.replace(/\D/g, '').padStart(5, '0')}` });
    db.prepare('INSERT INTO csp_org (business_id, csp_code, micro_entrepreneur_id, district_id, state_id, synced_at) VALUES (?, ?, ?, ?, ?, 1)').run(businessId, code, me, d, s);
  };
  for (let i = 1; i <= 6; i += 1) put(`P${i}`, patna, bihar);
  for (let i = 1; i <= 3; i += 1) put(`S${i}`, sirsa, haryana);
  put('D1', newDelhi, delhi);
  return { db, businessId };
}

// a fake of the weather service: Patna has 70 mm of rain today, nowhere else has anything
const COORD = { Patna: [25.6, 85.1], Sirsa: [29.5, 75.0], 'New Delhi': [28.6, 77.2] };
const STATE_OF = { Patna: 'Bihar', Sirsa: 'Haryana', 'New Delhi': 'Delhi' };
function fakeFetch({ failWeather = false } = {}) {
  return async (url) => {
    const u = new URL(url);
    const json = async () => {
      if (u.hostname.startsWith('geocoding')) { const n = u.searchParams.get('name'); return { results: COORD[n] ? [{ latitude: COORD[n][0], longitude: COORD[n][1], admin1: STATE_OF[n] }] : [] }; }
      if (failWeather) throw new Error('the weather service answered 503');
      const lats = u.searchParams.get('latitude').split(',').map(Number);
      const days = u.searchParams.get('start_date') ? ['2026-10-26', '2026-10-27', '2026-10-28'] : ['2026-10-29', TODAY, '2026-10-31', '2026-11-01', '2026-11-02'];
      return lats.map((lat) => ({ daily: { time: days, precipitation_sum: days.map((d) => (lat === 25.6 && d === TODAY ? 70 : 0)), temperature_2m_max: days.map(() => 30), temperature_2m_min: days.map(() => 18), wind_gusts_10m_max: days.map(() => 20), weather_code: days.map(() => 1) } }));
    };
    if (failWeather && !u.hostname.startsWith('geocoding')) return { ok: false, status: 503, json };
    return { ok: true, status: 200, json };
  };
}

const goodNews = JSON.stringify({ result: 'x' });
const newsText = (items) => JSON.stringify({ items });
const SBI = { area: 'All India', kind: 'sbi_strike', status: 'announced', starts_on: '2026-11-02', ends_on: '2026-11-03', summary: 'SBI staff unions have announced a two day strike; branches may be shut.', source_url: 'https://aibea.in/circular-1' };

test('the districts of the hierarchy become places with their CSP counts, and one state is one state however it is spelled', () => {
  const { db, businessId } = setup();
  assert.equal(areaWatch.syncPlaces(db, businessId), 3);
  const rows = db.prepare('SELECT district, state, csps FROM area_place WHERE business_id = ? ORDER BY district').all(businessId).map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ district: 'New Delhi', state: 'Delhi', csps: 1 }, { district: 'Patna', state: 'Bihar', csps: 6 }, { district: 'Sirsa', state: 'Haryana', csps: 3 }]);
  areaWatch.syncPlaces(db, businessId);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM area_place').get().n, 3, 'running again does not double them');
});

test('weather flags use fixed thresholds: 30 mm is significant rain, 64.5 mm heavy, 40 degrees heat, 4 degrees a cold wave', () => {
  const f = (o) => weather.flagsFor({ rain_mm: 0, tmax: 25, tmin: 15, gust_kmh: 10, code: 1, ...o }).map((x) => x.key);
  assert.deepEqual(f({}), []);
  assert.deepEqual(f({ rain_mm: 30 }), ['rain']);
  assert.deepEqual(f({ rain_mm: 70 }), ['heavy_rain']);
  assert.deepEqual(f({ tmax: 41 }), ['heat']);
  assert.deepEqual(f({ tmax: 46 }), ['severe_heat']);
  assert.deepEqual(f({ tmin: 3 }), ['cold']);
  assert.deepEqual(f({ gust_kmh: 65, code: 95 }), ['wind', 'storm']);
  assert.deepEqual(f({ rain_mm: null, tmax: null, tmin: null, gust_kmh: null, code: null }), [], 'a missing reading is not a flag');
});

test('a daily run finds the places, reads their weather and keeps only well-formed SBI news with a source', async () => {
  const { db, businessId } = setup();
  const text = newsText([
    SBI,
    { ...SBI, kind: 'bank_strike', source_url: 'https://x.in/other-bank' },        // a kind that is not SBI: dropped
    { ...SBI, source_url: '' },                                                    // no source: dropped
    { ...SBI, area: 'Mars' },                                                      // not one of our states: dropped
    { ...SBI, starts_on: '2027-03-01' },                                           // too far away: dropped
    { ...SBI, area: 'Bihar', kind: 'sbi_outage', status: 'confirmed', starts_on: '2026-10-31', ends_on: null, summary: 'SBI will be down for maintenance on the night of 31 Oct.', source_url: 'https://sbi.co.in/notice' },
  ]);
  const r = await areaWatch.run(db, { businessId, nowMs: NOW, fetchFn: fakeFetch(), runClaude: async () => text });
  assert.equal(r.status, 'completed', r.problems.join('; '));
  assert.equal(r.places, 3);
  assert.equal(r.alerts, 2, 'two of six items survive');
  const o = areaWatch.overview(db, businessId, NOW);
  assert.equal(o.available, true);
  assert.equal(o.csps, 10);
  assert.equal(o.totals.csps_with_significant_rain, 6, 'Patna has 6 CSPs and 70 mm of rain');
  const bihar = o.states.find((s) => s.state === 'Bihar');
  assert.deepEqual(bihar.today.flagged, { heavy_rain: 6 });
  assert.equal(bihar.today.worst[0].district, 'Patna');
  assert.equal(o.states.find((s) => s.state === 'Haryana').today.any, 0);
  assert.deepEqual(o.alerts.map((a) => a.kind), ['sbi_outage', 'sbi_strike']);
  assert.ok(o.alerts.every((a) => a.source_url.startsWith('https://')));
  // the same news the next day is not stored twice
  const again = await areaWatch.run(db, { businessId, nowMs: NOW + 3600e3, fetchFn: fakeFetch(), runClaude: async () => text });
  assert.equal(again.alerts, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM area_alert').get().n, 2);
});

test('the first run also brings in the past days so earlier slumps can be explained; the history is kept', async () => {
  const { db, businessId } = setup();
  db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 10, 0, 0)').run(businessId, 'P1', '2026-10-26');
  await areaWatch.run(db, { businessId, nowMs: NOW, fetchFn: fakeFetch(), runClaude: null });
  const shares = areaWatch.dailyShares(db, businessId, '2026-10-26', TODAY);
  assert.ok(shares.has('2026-10-26'), 'a past day is there');
  assert.equal(shares.get(TODAY).rain_share, 60, '6 of the 10 CSPs are in a district with 30 mm or more today');
  assert.equal(shares.get('2026-10-27').rain_share, 0);
});

test('a weather outage does not stop the news, and a news failure does not stop the weather: the run is partial and says what failed', async () => {
  const a = setup();
  const r1 = await areaWatch.run(a.db, { businessId: a.businessId, nowMs: NOW, fetchFn: fakeFetch({ failWeather: true }), runClaude: async () => newsText([SBI]) });
  assert.equal(r1.status, 'partial');
  assert.equal(r1.alerts, 1);
  assert.match(r1.problems.join(' '), /weather/);
  const b = setup();
  const r2 = await areaWatch.run(b.db, { businessId: b.businessId, nowMs: NOW, fetchFn: fakeFetch(), runClaude: async () => { throw new Error('the Claude CLI took too long'); } });
  assert.equal(r2.status, 'partial');
  assert.equal(r2.weather_rows > 0, true);
  assert.match(r2.problems.join(' '), /news: the Claude CLI took too long/);
  assert.equal(b.db.prepare("SELECT status FROM area_watch_run").get().status, 'partial');
  const c = setup();
  const r3 = await areaWatch.run(c.db, { businessId: c.businessId, nowMs: NOW, fetchFn: fakeFetch({ failWeather: true }), runClaude: async () => { throw new Error('x'); } });
  assert.equal(r3.status, 'failed');
});

test('the news answer is checked before anything is kept: it must be JSON in the fixed shape, with a source link and dates near today', () => {
  assert.deepEqual(news.clean('I could not find anything.', ['Bihar'], TODAY), { items: [], dropped: 0, parsed: false });
  assert.equal(news.clean('{ not json', ['Bihar'], TODAY).parsed, false);
  const ok = news.clean(`Here you go: ${newsText([SBI])}`, ['Bihar'], TODAY);
  assert.equal(ok.items.length, 1, 'text around the JSON is tolerated');
  assert.equal(ok.items[0].source_url, 'https://aibea.in/circular-1');
  assert.equal(news.clean(newsText([{ ...SBI, ends_on: '2026-10-01' }]), ['Bihar'], TODAY).dropped, 1, 'it cannot end before it starts');
  assert.equal(news.clean(newsText([{ ...SBI, summary: 'short' }]), ['Bihar'], TODAY).dropped, 1);
  assert.match(news.promptFor(['Bihar', 'Haryana'], TODAY), /ONLY these things/);
  assert.match(news.promptFor(['Bihar'], TODAY), /Ignore strikes at other single banks/);
});

test('the Claude CLI runner asks with web search allowed and reads the result text', async () => {
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([cmd, args]);
    const handlers = {};
    const child = { stdout: { on: (e, f) => { handlers.data = f; } }, stdin: { on() {}, write(p) { calls.push(p.slice(0, 20)); }, end() { setImmediate(() => { handlers.data(JSON.stringify({ result: 'hello', is_error: false })); handlers.close(0); }); } }, on: (e, f) => { handlers[e] = f; }, kill() {} };
    return child;
  };
  const run = news.createRunner({ settings: { get: (k) => (k === 'llm.claude_cli.path' ? '/opt/claude' : undefined) }, spawn });
  assert.equal(await run('Today is'), 'hello');
  assert.equal(calls[0][0], '/opt/claude');
  assert.deepEqual(calls[0][1], ['-p', '--output-format', 'json', '--allowedTools', 'WebSearch']);
});

test('it runs once a day after its time, not before, and a finished day is not repeated', async () => {
  const { db, businessId } = setup();
  const ran = [];
  const mk = (ms, status = 'completed') => createScheduler({ db, now: () => new Date(ms), runnerFor: () => null, runFn: async (d, o) => { ran.push(o.businessId); d.prepare("INSERT INTO area_watch_run (id, business_id, trigger, started_at, status) VALUES (?, ?, 'scheduled', ?, ?)").run(crypto.randomUUID(), o.businessId, o.nowMs, status); } });
  await mk(Date.parse('2026-10-30T02:00:00Z')).tick();
  assert.equal(ran.length, 0, 'before 03:00 UTC (08:30 IST)');
  await mk(NOW).tick();
  assert.deepEqual(ran, [businessId]);
  await mk(NOW + 3600e3).tick();
  assert.equal(ran.length, 1, 'already done today');
  await mk(Date.parse('2026-10-31T03:05:00Z')).tick();
  assert.equal(ran.length, 2, 'and again the next day');
});

test('the page answers through the real handler for the operator only, and a path the server does not hand over is not matched', async () => {
  const { db, businessId } = setup();
  await areaWatch.run(db, { businessId, nowMs: NOW, fetchFn: fakeFetch(), runClaude: null });
  const handle = areaWatch.createHandler(db);
  const call = async (method, path, auth) => { const res = { status: null, body: '', writeHead(s) { this.status = s; return this; }, end(b) { this.body = b; } }; const handled = await handle({ method, url: `${path}?businessId=${businessId}`, auth }, res); return { handled, status: res.status, body: res.body ? JSON.parse(res.body) : null }; };
  assert.equal(areaWatch.matches('/api/v1/area-watch'), true);
  assert.equal(areaWatch.matches('/api/v1/area-watch/run'), true);
  assert.equal(areaWatch.matches('/api/v1/area-watch/other'), false);
  assert.equal((await call('GET', '/api/v1/area-watch', null)).status, 401);
  assert.equal((await call('GET', '/api/v1/area-watch', { role: 'standard_user', userId: 'u' })).status, 403);
  const ok = await call('GET', '/api/v1/area-watch', { role: 'operator', userId: 'op' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.available, true);
  assert.equal((await call('POST', '/api/v1/area-watch/run', { role: 'business_admin', userId: 'ba', businessId })).status, 403, 'only an operator runs it by hand');
});

test('a dropped connection is retried once, a server error is retried, and a client error is not', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) throw new Error('ETIMEDOUT'); return { ok: true, status: 200, json: async () => ({ results: [{ latitude: 1, longitude: 2, admin1: 'Bihar' }] }) }; };
  assert.deepEqual(await weather.geocode(flaky, 'Patna', 'Bihar'), { lat: 1, lon: 2 });
  assert.equal(calls, 2);
  let n = 0;
  const bad = async () => { n += 1; return { ok: false, status: 429, json: async () => ({}) }; };
  await assert.rejects(() => weather.geocode(bad, 'Patna', 'Bihar'), /answered 429/);
  assert.equal(n, 1, 'a client error is not retried');
  let m = 0;
  const down = async () => { m += 1; return { ok: false, status: 503, json: async () => ({}) }; };
  await assert.rejects(() => weather.geocode(down, 'Patna', 'Bihar'), /answered 503/);
  assert.equal(m, 2, 'a server error is tried twice');
  assert.equal(typeof weather.ipv4Fetch, 'function');
});

test('a district the map does not know by the bank spelling is found under the name the map uses, inside the right state only', async () => {
  const seen = [];
  const map = async (url) => {
    const name = new URL(url).searchParams.get('name'); seen.push(name);
    const known = { Motihari: { latitude: 26.65, longitude: 84.9, admin1: 'Bihar' }, Delhi: { latitude: 28.6, longitude: 77.2, admin1: 'Delhi' }, Noida: { latitude: 28.5, longitude: 77.4, admin1: 'Uttar Pradesh' } };
    return { ok: true, status: 200, json: async () => ({ results: known[name] ? [known[name]] : [] }) };
  };
  assert.deepEqual(await weather.geocode(map, 'Purbi Champaran', 'Bihar'), { lat: 26.65, lon: 84.9 });
  assert.deepEqual(seen, ['Purbi Champaran', 'Motihari'], 'it asks with the bank spelling first, then the other name');
  assert.deepEqual(await weather.geocode(map, 'North-East Delhi', 'Delhi'), { lat: 28.6, lon: 77.2 });
  assert.deepEqual(await weather.geocode(map, 'Gautam Buddha Nagar', 'Uttar Pradesh'), { lat: 28.5, lon: 77.4 });
  assert.equal(await weather.geocode(map, 'Gautam Buddha Nagar', 'Bihar'), null, 'a match in another state is not accepted');
  assert.equal(await weather.geocode(map, 'Nowhere', 'Bihar'), null);
  for (const k of Object.keys(weather.ALIASES)) assert.equal(k, k.toLowerCase(), 'aliases are keyed in lower case');
});

test('a district no map spelling finds falls back to the coordinates of its town', async () => {
  const empty = async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) });
  assert.deepEqual(await weather.geocode(empty, 'Lakhisarai', 'Bihar'), { lat: 25.17, lon: 86.09 });
  assert.equal(await weather.geocode(empty, 'Somewhere', 'Bihar'), null);
});

test('SBI news is wider than strikes: a rule, payment, holiday, scheme or security item is kept with what it could do to activity, and one with no effect or an unknown topic is dropped', () => {
  const POLICY = { area: 'All India', kind: 'other', topic: 'policy', direction: 'down', status: 'confirmed', starts_on: '2026-10-30', ends_on: null, summary: 'SBI revised the commission slab for cash withdrawal at BC kiosks from 1 November.', effect: 'Lower commission per cash withdrawal could cut earnings for CSPs that mostly do cash withdrawals.', source_url: 'https://sbi.co.in/circular-2' };
  const r = news.clean(newsText([POLICY, SBI]), ['Bihar'], TODAY);
  assert.equal(r.items.length, 2);
  const p = r.items.find((i) => i.topic === 'policy');
  assert.equal(p.direction, 'down');
  assert.match(p.effect, /Lower commission/);
  const s = r.items.find((i) => i.kind === 'sbi_strike');
  assert.equal(s.topic, 'disruption', 'an item with no topic is a disruption, as before');
  assert.equal(news.clean(newsText([{ ...POLICY, effect: '' }]), ['Bihar'], TODAY).dropped, 1, 'a policy item must say what it could do');
  assert.equal(news.clean(newsText([{ ...POLICY, topic: 'gossip' }]), ['Bihar'], TODAY).dropped, 1);
  assert.equal(news.clean(newsText([{ ...POLICY, starts_on: '2026-09-01' }]), ['Bihar'], TODAY).dropped, 1, 'too old');
  assert.match(news.promptFor(['Bihar'], TODAY), /topic "policy"/);
  assert.match(news.promptFor(['Bihar'], TODAY), /"effect"/);
});

test('the dashboard shows news that is happening now or still ahead: a holiday that has passed is gone, while a recent rule change stays', () => {
  const { db, businessId } = setup();
  areaWatch.syncPlaces(db, businessId);
  const ins = db.prepare("INSERT INTO area_alert (id, business_id, kind, area, status, starts_on, ends_on, summary, source_url, found_on, created_at, topic, effect, direction) VALUES (?, ?, ?, ?, 'announced', ?, ?, ?, 'https://x.example/a', ?, 1, ?, ?, 'unclear')");
  const today = '2026-11-23';
  ins.run('old-holiday', businessId, 'other', 'Punjab', '2026-11-09', null, 'Banks were closed on 9 November for Diwali.', '2026-11-09', 'holiday', 'Branches shut.');
  ins.run('next-holiday', businessId, 'other', 'Bihar', '2026-11-26', null, 'Banks closed on 26 November.', '2026-11-20', 'holiday', 'Branches shut.');
  ins.run('recent-rule', businessId, 'other', 'All India', '2026-11-15', null, 'SBI revised the slab.', '2026-11-18', 'policy', 'Lower commission.');
  ins.run('old-rule', businessId, 'other', 'All India', '2026-10-01', null, 'An old rule change.', '2026-10-05', 'policy', 'Old.');
  const o = areaWatch.overview(db, businessId, Date.parse(`${today}T06:00:00Z`));
  const kept = o.alerts.map((a) => a.summary);
  assert.ok(!kept.some((s) => /Diwali/.test(s)), 'the Diwali holiday has passed');
  assert.ok(kept.some((s) => /26 November/.test(s)), 'the coming holiday stays');
  assert.ok(kept.some((s) => /revised the slab/.test(s)), 'a rule changed five days ago stays');
  assert.ok(!kept.some((s) => /old rule change/.test(s)), 'a rule change found over two weeks ago goes');
});

test('a long news summary is cut at the end of a sentence or a word, never in the middle of one', () => {
  const long = `${'RBI issued new rules for cash pay-in through business correspondents and set limits. '.repeat(8)}Cash pay-out is capped at ten thousand rupees per transaction and twenty five thousand per beneficiary in a month.`;
  const r = news.clean(newsText([{ ...SBI, summary: long }]), ['Bihar'], TODAY);
  assert.equal(r.items.length, 1);
  const s = r.items[0].summary;
  assert.ok(s.length <= 421, `${s.length}`);
  assert.match(s, /[.…]$/, 'ends at a sentence or with an ellipsis');
  assert.ok(!/ [a-z]{1,3}$/.test(s) || /[.…]$/.test(s), 'no cut word at the end');
});
