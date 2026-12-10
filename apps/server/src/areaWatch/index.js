'use strict';

// Area watch: every day, where the CSPs are, the weather there, and SBI disruption news. Read-only for the agents for now: it tells people what is going on and explains
// slumps afterwards; it never holds or changes a message by itself.
//
//   places   one row per district the CSPs sit in (from the hierarchy), found on the map once
//   weather  rain, heat, cold, wind per place per day: the next days as a forecast, and (once, on the first run) the past months so earlier slumps can be explained
//   news     SBI strikes and outages, found by the Claude CLI searching the web, kept only with a source link (see ./news.js)
//
//   GET  /api/v1/area-watch?businessId=...        today's picture
//   POST /api/v1/area-watch/run?businessId=...    run it now (operator)

const crypto = require('node:crypto');
const weather = require('./weather');
const news = require('./news');

const BASE_PATH = '/api/v1/area-watch';
const PATHS = [BASE_PATH, `${BASE_PATH}/run`];
const matches = (pathname) => PATHS.includes(pathname);
const IST_MS = 5.5 * 3600e3;
const DAY = 86400e3;
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

/** "Nct Of Delhi", "DELHI" and "delhi" are one state */
function stateName(raw) {
  const s = String(raw || '').replace(/\bNct Of\b/i, '').trim();
  if (!s) return null;
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bAnd\b/g, 'and');
}

/** one place per district of the hierarchy, with how many CSPs are in it */
function syncPlaces(db, businessId) {
  const rows = db.prepare(`SELECT d.name AS district, s.name AS state, COUNT(*) AS n FROM csp_org o JOIN org_node d ON d.id = o.district_id LEFT JOIN org_node s ON s.id = o.state_id
                            WHERE o.business_id = ? GROUP BY o.district_id`).all(businessId);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE area_place SET csps = 0 WHERE business_id = ?').run(businessId);
    const up = db.prepare(`INSERT INTO area_place (id, business_id, district, state, csps) VALUES (?, ?, ?, ?, ?)
                           ON CONFLICT (business_id, state, district) DO UPDATE SET csps = excluded.csps`);
    for (const r of rows) {
      const state = stateName(r.state); const district = stateName(r.district);
      if (state && district) up.run(crypto.randomUUID(), businessId, district, state, r.n);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return db.prepare('SELECT COUNT(*) AS n FROM area_place WHERE business_id = ? AND csps > 0').get(businessId).n;
}

/** finds each new district on the map once; one that is not found is tried again after a week */
async function locate(db, businessId, fetchFn, nowMs) {
  const todo = db.prepare('SELECT id, district, state FROM area_place WHERE business_id = ? AND csps > 0 AND lat IS NULL AND (located_at IS NULL OR located_at < ?)').all(businessId, nowMs - 7 * DAY);
  let found = 0; let missing = 0;
  const save = db.prepare('UPDATE area_place SET lat = ?, lon = ?, located_at = ? WHERE id = ?');
  for (const p of todo) {
    let hit = null;
    try { hit = await weather.geocode(fetchFn, p.district, p.state); } catch (e) { if (found + missing === 0) throw e; }
    save.run(hit ? hit.lat : null, hit ? hit.lon : null, nowMs, p.id);
    if (hit) found += 1; else missing += 1;
  }
  return { found, missing };
}

const upsertWeather = (db, placeId, rows, forecastFrom, nowMs) => {
  const up = db.prepare(`INSERT INTO area_weather (place_id, date, rain_mm, tmax, tmin, gust_kmh, code, flags, is_forecast, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT (place_id, date) DO UPDATE SET rain_mm = excluded.rain_mm, tmax = excluded.tmax, tmin = excluded.tmin, gust_kmh = excluded.gust_kmh, code = excluded.code,
                           flags = excluded.flags, is_forecast = excluded.is_forecast, fetched_at = excluded.fetched_at`);
  let n = 0;
  for (const r of rows) { up.run(placeId, r.date, r.rain_mm, r.tmax, r.tmin, r.gust_kmh, r.code, JSON.stringify(weather.flagsFor(r)), r.date >= forecastFrom ? 1 : 0, nowMs); n += 1; }
  return n;
};

/** the next days as a forecast, and, until it has been done once, the past months from the archive so that earlier slumps can be explained */
async function loadWeather(db, businessId, fetchFn, nowMs) {
  const places = db.prepare('SELECT id, lat, lon FROM area_place WHERE business_id = ? AND csps > 0 AND lat IS NOT NULL').all(businessId);
  if (!places.length) return 0;
  const today = istDate(nowMs);
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const [id, rows] of await weather.fetchDaily(fetchFn, places, { pastDays: 1, forecastDays: 4 })) n += upsertWeather(db, id, rows, today, nowMs);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const earliest = db.prepare('SELECT MIN(w.date) AS d FROM area_weather w JOIN area_place p ON p.id = w.place_id WHERE p.business_id = ? AND w.is_forecast = 0').get(businessId).d;
  const wanted = (db.prepare('SELECT MIN(date) AS d FROM src_daily WHERE business_id = ?').get(businessId) || {}).d || addDays(today, -120);
  const end = addDays(today, -2); // the archive trails the present by about two days
  if ((!earliest || earliest > wanted) && wanted < end) {
    const past = await weather.fetchDaily(fetchFn, places, { start: wanted, end });
    db.exec('BEGIN');
    try { for (const [id, rows] of past) n += upsertWeather(db, id, rows, today, nowMs); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return n;
}

async function loadNews(db, businessId, runClaude, nowMs) {
  const states = db.prepare('SELECT DISTINCT state FROM area_place WHERE business_id = ? AND csps > 0 ORDER BY state').all(businessId).map((r) => r.state);
  const today = istDate(nowMs);
  const r = await news.checkNews({ states, today, runClaude });
  const ins = db.prepare('INSERT OR IGNORE INTO area_alert (id, business_id, kind, area, status, starts_on, ends_on, summary, source_url, found_on, created_at, topic, effect, direction) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  let added = 0;
  for (const it of r.items) added += ins.run(crypto.randomUUID(), businessId, it.kind, it.area, it.status, it.starts_on, it.ends_on, it.summary, it.source_url, today, nowMs, it.topic || 'disruption', it.effect || null, it.direction || 'unclear').changes;
  return { ...r, added };
}

/** One daily run. Each part is tried on its own: a weather outage does not stop the news and the other way round. Never throws. */
async function run(db, { businessId, nowMs = Date.now(), trigger = 'scheduled', fetchFn = weather.ipv4Fetch, runClaude = null } = {}) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO area_watch_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, 'running')").run(id, businessId, trigger, nowMs);
  const problems = []; let places = 0; let weatherRows = 0; let alerts = 0; let attempted = 0; let worked = 0;
  try { places = syncPlaces(db, businessId); } catch (e) { problems.push(`places: ${e.message}`); }
  if (places) {
    attempted += 1;
    try { const l = await locate(db, businessId, fetchFn, nowMs); weatherRows = await loadWeather(db, businessId, fetchFn, nowMs); worked += 1; if (l.missing) problems.push(`${l.missing} district${l.missing === 1 ? '' : 's'} could not be found on the map`); } catch (e) { problems.push(`weather: ${e.message}`); }
  }
  if (runClaude) {
    attempted += 1;
    try { const n = await loadNews(db, businessId, runClaude, nowMs); alerts = n.added; if (!n.parsed) problems.push('news: the answer could not be read'); else worked += 1; } catch (e) { problems.push(`news: ${e.message}`); }
  }
  const status = attempted > 0 && worked === attempted && !problems.length ? 'completed' : worked === 0 ? 'failed' : 'partial';
  db.prepare('UPDATE area_watch_run SET status = ?, finished_at = ?, places = ?, weather_rows = ?, alerts = ?, error = ? WHERE id = ?').run(status, Date.now(), places, weatherRows, alerts, problems.join('; ') || null, id);
  return { id, status, places, weather_rows: weatherRows, alerts, problems };
}

const parseFlags = (t) => { try { return JSON.parse(t) || []; } catch { return []; } };

/** today's picture: per state the CSPs hit by each kind of weather, the worst districts, the next days, and the SBI news that is current */
function overview(db, businessId, nowMs = Date.now()) {
  const today = istDate(nowMs);
  const places = db.prepare('SELECT id, district, state, csps FROM area_place WHERE business_id = ? AND csps > 0').all(businessId);
  if (!places.length) return { available: false, reason: 'The first daily run has not happened yet, so there is nothing to show.' };
  const by = new Map(places.map((p) => [p.id, p]));
  const wx = db.prepare(`SELECT w.place_id, w.date, w.rain_mm, w.tmax, w.tmin, w.gust_kmh, w.flags, w.is_forecast FROM area_weather w JOIN area_place p ON p.id = w.place_id
                          WHERE p.business_id = ? AND w.date BETWEEN ? AND ?`).all(businessId, today, addDays(today, 3));
  const days = [0, 1, 2, 3].map((i) => addDays(today, i));
  const states = new Map();
  for (const p of places) if (!states.has(p.state)) states.set(p.state, { state: p.state, csps: 0, today: { flagged: {}, any: 0, max_rain_mm: null, max_tmax: null, min_tmin: null, worst: [] }, next: days.slice(1).map((date) => ({ date, any: 0, rain: 0 })) });
  for (const p of places) states.get(p.state).csps += p.csps;
  let anyToday = 0; let rainToday = 0; const total = places.reduce((a, p) => a + p.csps, 0);
  for (const r of wx) {
    const p = by.get(r.place_id); if (!p) continue;
    const s = states.get(p.state); const flags = parseFlags(r.flags);
    if (r.date === today) {
      for (const f of flags) s.today.flagged[f.key] = (s.today.flagged[f.key] || 0) + p.csps;
      if (flags.length) { s.today.any += p.csps; anyToday += p.csps; }
      if (r.rain_mm >= weather.T.rain) rainToday += p.csps;
      if (r.rain_mm !== null && (s.today.max_rain_mm === null || r.rain_mm > s.today.max_rain_mm)) s.today.max_rain_mm = r.rain_mm;
      if (r.tmax !== null && (s.today.max_tmax === null || r.tmax > s.today.max_tmax)) s.today.max_tmax = r.tmax;
      if (r.tmin !== null && (s.today.min_tmin === null || r.tmin < s.today.min_tmin)) s.today.min_tmin = r.tmin;
      if (flags.length) s.today.worst.push({ district: p.district, csps: p.csps, rain_mm: r.rain_mm, tmax: r.tmax, tmin: r.tmin, flags: flags.map((f) => f.label) });
    } else {
      const k = s.next.find((x) => x.date === r.date);
      if (k && flags.length) { k.any += p.csps; if (r.rain_mm >= weather.T.rain) k.rain += p.csps; }
    }
  }
  for (const s of states.values()) s.today.worst = s.today.worst.sort((a, b) => b.csps - a.csps).slice(0, 5);
  const alerts = db.prepare(`SELECT kind, area, status, starts_on, ends_on, summary, source_url, found_on, topic, effect, direction FROM area_alert
                              WHERE business_id = ? AND ((starts_on <= ? AND (ends_on >= ? OR (ends_on IS NULL AND starts_on >= ?))) OR (topic IN ('policy', 'payments', 'scheme', 'security') AND found_on >= ?)) ORDER BY starts_on, area`).all(businessId, addDays(today, 14), today, addDays(today, -3), addDays(today, -14));
  const last = db.prepare('SELECT status, started_at, finished_at, places, weather_rows, alerts, error FROM area_watch_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) || null;
  const have = wx.some((r) => r.date === today);
  return {
    available: true, today, csps: total, weather_ready: have, last_run: last,
    totals: { csps_with_weather_flag: anyToday, csps_with_significant_rain: rainToday },
    states: [...states.values()].sort((a, b) => b.csps - a.csps), alerts,
  };
}

const RISK_KEYS = new Set(['heavy_rain', 'rain', 'storm', 'wind', 'severe_heat']);

/**
 * Which CSPs are in trouble on a given day, as a Map of CSP code to { place, flags, strike }: in a district with significant rain, a storm, strong wind or severe heat that day (a
 * measurement, from the weather the daily run stored), or in an area where a confirmed or announced SBI strike covers the day. The RM plan uses it to call those CSPs later, not never.
 */
function cspRisk(db, businessId, date) {
  const out = new Map();
  try {
    const places = new Map(db.prepare('SELECT id, district, state FROM area_place WHERE business_id = ? AND csps > 0').all(businessId).map((p) => [`${p.state}|${p.district}`, p]));
    const wx = new Map(db.prepare('SELECT w.place_id, w.flags FROM area_weather w JOIN area_place p ON p.id = w.place_id WHERE p.business_id = ? AND w.date = ?').all(businessId, date).map((r) => [r.place_id, parseFlags(r.flags).filter((f) => RISK_KEYS.has(f.key))]));
    const strikes = db.prepare("SELECT area, summary FROM area_alert WHERE business_id = ? AND kind = 'sbi_strike' AND status IN ('confirmed', 'announced') AND starts_on <= ? AND COALESCE(ends_on, starts_on) >= ?").all(businessId, date, date);
    const rows = db.prepare('SELECT o.csp_code AS code, d.name AS district, s.name AS state FROM csp_org o JOIN org_node d ON d.id = o.district_id LEFT JOIN org_node s ON s.id = o.state_id WHERE o.business_id = ?').all(businessId);
    for (const r of rows) {
      const state = stateName(r.state); const district = stateName(r.district);
      const place = places.get(`${state}|${district}`);
      const flags = place ? (wx.get(place.id) || []) : [];
      const strike = strikes.find((s) => s.area === 'All India' || s.area === state);
      if (flags.length || strike) out.set(r.code, { place: `${district}${state ? `, ${state}` : ''}`, flags: flags.map((f) => f.label), strike: strike ? strike.summary : null });
    }
  } catch { /* the area tables are not there yet: nobody is flagged */ }
  return out;
}

/** for the Impact page: per day, the share of CSPs in a district with significant rain (30 mm or more) */
function dailyShares(db, businessId, from, to) {
  const out = new Map();
  try {
    for (const r of db.prepare(`SELECT w.date, SUM(p.csps) AS total, SUM(CASE WHEN w.rain_mm >= ? THEN p.csps ELSE 0 END) AS rain FROM area_weather w JOIN area_place p ON p.id = w.place_id
                                  WHERE p.business_id = ? AND w.date BETWEEN ? AND ? GROUP BY w.date`).all(weather.T.rain, businessId, from, to)) out.set(r.date, { total: r.total, rain_share: r.total ? Math.round((r.rain / r.total) * 1000) / 10 : 0 });
  } catch { /* the tables are not there yet */ }
  return out;
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'The area watch is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
  return { status: 200, businessId };
}

function createHandler(db, { runClaude = null, fetchFn = undefined } = {}) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!matches(url.pathname)) return false;
    const send = (r) => { res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(r.body)); return true; };
    const q = Object.fromEntries(url.searchParams);
    const ok = route({ db, actor: req.auth }, q);
    if (ok.status !== 200) return send(ok);
    if (url.pathname === BASE_PATH) {
      if (req.method !== 'GET') { res.writeHead(405).end(); return true; }
      return send({ status: 200, body: overview(db, ok.businessId, Date.now()) });
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return true; }
    if (req.auth.role !== 'operator') return send(err(403, 'forbidden', 'Only an operator can run it by hand.'));
    const r = await run(db, { businessId: ok.businessId, trigger: 'manual', runClaude: runClaude && runClaude(), fetchFn });
    return send({ status: 200, body: r });
  };
}

module.exports = { BASE_PATH, PATHS, matches, run, overview, cspRisk, dailyShares, syncPlaces, locate, loadWeather, loadNews, createHandler, route, stateName, istDate };
