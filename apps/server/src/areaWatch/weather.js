'use strict';

// Weather where the CSPs are. Free Open-Meteo data (no key): a place is found once by name, then each day's rain, heat, cold, wind and weather code are read for it and turned
// into plain flags with fixed thresholds (the same classes the India Meteorological Department uses). No AI is involved: weather is a measurement.

const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const DAILY = 'precipitation_sum,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,weather_code';
const BATCH = 40;

// thresholds: rain over 24 h in mm (IMD: heavy from 64.5), temperature in degrees C (IMD: heat wave from 40 on the plains, severe from 45; cold wave at 4 or below), gusts in km/h
const T = { rain: 30, heavy_rain: 64.5, heat: 40, severe_heat: 45, cold: 4, wind: 60 };
const LABEL = { rain: 'Significant rain', heavy_rain: 'Heavy rain', heat: 'Heat', severe_heat: 'Severe heat', cold: 'Cold wave', wind: 'Strong wind', storm: 'Thunderstorm', fog: 'Fog' };

/** the flags of one day: [{ key, label, severe }] */
function flagsFor(d) {
  const out = [];
  const add = (key, severe = false) => out.push({ key, label: LABEL[key], severe });
  if (d.rain_mm !== null && d.rain_mm !== undefined && d.rain_mm >= T.heavy_rain) add('heavy_rain', true);
  else if (d.rain_mm !== null && d.rain_mm !== undefined && d.rain_mm >= T.rain) add('rain');
  if (d.tmax !== null && d.tmax !== undefined && d.tmax >= T.severe_heat) add('severe_heat', true);
  else if (d.tmax !== null && d.tmax !== undefined && d.tmax >= T.heat) add('heat');
  if (d.tmin !== null && d.tmin !== undefined && d.tmin <= T.cold) add('cold');
  if (d.gust_kmh !== null && d.gust_kmh !== undefined && d.gust_kmh >= T.wind) add('wind');
  if ([95, 96, 99].includes(d.code)) add('storm', true);
  if ([45, 48].includes(d.code)) add('fog');
  return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\bnct of\b/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const sameState = (a, b) => { const x = norm(a); const y = norm(b); return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x)); };

const https = require('node:https');

/**
 * The real fetch: over IPv4 only. The server's route to the weather service over IPv6 is unreliable (it timed out about half the time while IPv4 never did), and a plain fetch tries
 * IPv6 first. Same shape as fetch: it answers { ok, status, json() }.
 */
function ipv4Fetch(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { family: 4, timeout: 25_000, headers: { 'User-Agent': 'TARA-area-watch' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 8e6) body += c; });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(body) }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (signal) signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
  });
}

/** one request, tried twice: a dropped connection is retried once after a short pause */
const get = async (fetchFn, url) => {
  let last;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(25_000) });
      if (!res.ok) { last = new Error(`the weather service answered ${res.status}`); if (res.status < 500) throw last; } else return await res.json();
    } catch (e) { last = e; if (/answered 4\d\d/.test(String(e.message))) throw e; }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 600));
  }
  throw last;
};

// The hierarchy spells some districts the way the bank does, which a map does not know. These are the same places under the name the map uses (the district town, or the
// old or short name). The first spelling that is found inside the right state wins.
const ALIASES = {
  'purbi champaran': ['Motihari'], 'kushi nagar': ['Kushinagar', 'Padrauna'], 'north east delhi': ['Delhi'], 'east delhi': ['Delhi'], 'south west delhi': ['Delhi'],
  'gautam buddha nagar': ['Noida', 'Greater Noida'], 'kanpur dehat': ['Akbarpur', 'Kanpur'], 'kanpur nagar': ['Kanpur'], nalanda: ['Bihar Sharif'],
  'east singhbhum': ['Jamshedpur'], 'west singhbhum': ['Chaibasa'], sahebganj: ['Sahibganj'], sirmaur: ['Nahan', 'Sirmour'], 'sahibzada ajit singh nagar': ['Mohali', 'SAS Nagar'],
  lakhisarai: ['Lakhisarai', 'Lakhi Sarai'], 'ambedkar nagar': ['Akbarpur', 'Tanda'], 'jyotiba phule nagar': ['Amroha'], 'pashchim champaran': ['Bettiah'],
  'saraikela kharsawan': ['Saraikela', 'Seraikela'], malerkotla: ['Malerkotla', 'Maler Kotla'], allahabad: ['Prayagraj'], barabanki: ['Bara Banki', 'Barabanki'], 'fatehgarh sahib': ['Sirhind', 'Fatehgarh Sahib'],
};

async function lookup(fetchFn, name, state) {
  const j = await get(fetchFn, `${GEOCODE}?name=${encodeURIComponent(name)}&count=10&language=en&format=json&country_code=IN`);
  const hit = (j.results || []).find((r) => sameState(r.admin1, state)) || null;
  return hit ? { lat: hit.latitude, lon: hit.longitude } : null;
}

/** { lat, lon } of a district, or null when the service has no match inside that state under its name or any of its other names */
async function geocode(fetchFn, district, state) {
  const first = await lookup(fetchFn, district, state);
  if (first) return first;
  for (const alt of ALIASES[norm(district)] || []) {
    const hit = await lookup(fetchFn, alt, state);
    if (hit) return hit;
  }
  return FIXED[norm(district)] || null; // last resort: a place the map cannot find under any name
}

// the few districts that no map spelling finds: their town's coordinates
const FIXED = { lakhisarai: { lat: 25.17, lon: 86.09 } };

/**
 * Daily values for several places. window = { forecastDays, pastDays } for the live forecast, or { start, end } for the archive of what already happened.
 * Returns Map placeId -> [{ date, rain_mm, tmax, tmin, gust_kmh, code }].
 */
async function fetchDaily(fetchFn, places, window) {
  const out = new Map();
  for (let i = 0; i < places.length; i += BATCH) {
    const part = places.slice(i, i + BATCH);
    const range = window.start ? `&start_date=${window.start}&end_date=${window.end}` : `&past_days=${window.pastDays}&forecast_days=${window.forecastDays}`;
    const url = `${window.start ? ARCHIVE : FORECAST}?latitude=${part.map((p) => p.lat).join(',')}&longitude=${part.map((p) => p.lon).join(',')}&daily=${DAILY}&timezone=Asia%2FKolkata${range}`;
    const j = await get(fetchFn, url);
    const list = Array.isArray(j) ? j : [j];
    list.forEach((loc, k) => {
      const d = loc && loc.daily;
      if (!d || !d.time || !part[k]) return;
      out.set(part[k].id, d.time.map((date, n) => ({ date, rain_mm: d.precipitation_sum[n], tmax: d.temperature_2m_max[n], tmin: d.temperature_2m_min[n], gust_kmh: d.wind_gusts_10m_max[n], code: d.weather_code[n] })));
    });
  }
  return out;
}

module.exports = { flagsFor, geocode, fetchDaily, sameState, ipv4Fetch, ALIASES, FIXED, T, LABEL };
