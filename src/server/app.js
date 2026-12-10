'use strict';

// Assembled application: the shared session layer + the five entity CRUD routers +
// the payments and messaging seams + the static UI, composed onto one Node http
// server. This is the app-bootstrap the individual entity tracks were written to be
// mounted into.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const compress = require('./compress');

const auth = require('./auth');
const { createProductsHandler } = require('./productsAdapter');

const users = require('./entities/users');
const businesses = require('./entities/businesses');
const goals = require('./entities/goals');
const achievements = require('./entities/achievements');
const me = require('./entities/microEntrepreneurs');
const jobs = require('./entities/jobs');
const whatsappTemplates = require('./entities/whatsappTemplates');
const emailTemplatePreviews = require('./jobs/nudgeSender/emailPreviewHttp');
const businessOnboarding = require('./onboarding/http');
const sheetSyncs = require('./entities/sheetSyncs');
const systemJobs = require('./entities/systemJobs');
const rmPortal = require('./entities/rmPortal');
const { isBlockedForRm } = require('./rmGate');
const { isBlockedForGuest } = require('./guestGate');
const { isBlockedForViewer, readerAuth } = require('./viewerGate');
const instructions = require('./instructions');
const welcome = require('./welcome');
const leaders = require('./leaders');
const inbox = require('./inbox');
const agent = require('./agent/router');
const agentPlans = require('./agent/plansRouter');
const dashboard = require('./dashboard');
const settings = require('./settings');
const dataSourceCredentials = require('./dataSourceCredentials');
const voiceCallHttp = require('./agent/voiceCallHttp');
// Audit-trail read resource (GET /api/v1/audit-log; every other verb -> 405). Its own
// http adapter matches only that path and reports back whether it handled the request, so
// it composes into the router chain exactly like the entity handlers below
// (docs/specs/audit-api-contract.md §1, docs/architecture/audit-trail-architecture.md §2). The capture (write)
// path is wired separately at the users mutation sites — see entities/users/repository.js.
const audit = require('./audit');
const workspace = require('./workspace');
const loginDay = require('./loginDay');
const voxbotHttp = require('./loginDay/voxbotHttp');
const today = require('./today');
const productAgentsHttp = require('./jobs/productAgents/http');
const leaderReportHttp = require('./reports/http');
const rmMailsHttp = require('./reports/rmMailsHttp');
const mailReply = require('./mailReply');
const consent = require('./consent');
const activity = require('./activity');
const agentsOverview = require('./agentsOverview');
const areaWatch = require('./areaWatch');
const commission = require('./commission');
const businessSettings = require('./businessSettings');
const demo = require('./demo');
const usage = require('./usage');
const schedule = require('./schedule');
const connectors = require('./connectors');
const productProjection = require('./productProjection');
const sourceSync = require('./sourceSync');
const orgApi = require('./org');
const { applySecurityHeaders } = require('./securityHeaders');
const { createRateLimiter } = require('./rateLimit');

const PUBLIC_DIR = path.join(__dirname, 'public');
const ME_PREFIX = '/api/v1/micro-entrepreneurs';
const AGENT_PREFIX = agent.BASE;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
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

// Static files are read once, compressed once, and kept in memory (re-read only when the file's
// mtime changes). Hashed build assets are cached by the browser for a year; index.html is always
// revalidated so a new deploy is picked up. Without this the 570 KB app bundle was re-read and
// re-sent uncompressed on every page load.
const staticCache = new Map();

function loadStatic(filePath) {
  const st = fs.statSync(filePath);
  const hit = staticCache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit;
  const raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath);
  const type = CONTENT_TYPES[ext] || 'application/octet-stream';
  const compressible = /javascript|text|json|svg/.test(type) && raw.length >= 1024;
  const entry = {
    mtimeMs: st.mtimeMs,
    type,
    raw,
    gzip: compressible ? zlib.gzipSync(raw, { level: 9 }) : null,
    etag: `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20)}"`,
  };
  staticCache.set(filePath, entry);
  return entry;
}

function sendStatic(req, res, filePath) {
  const e = loadStatic(filePath);
  const hashed = /[\\/]assets[\\/]/.test(filePath);
  const headers = {
    'Content-Type': e.type,
    ETag: e.etag,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === e.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const useGzip = e.gzip && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const body = useGzip ? e.gzip : e.raw;
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function serveStatic(req, res) {
  let pathname = new URL(req.url, 'http://internal').pathname;
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    // SPA fallback so deep links still render the app shell (never "Cannot GET /").
    const indexHtml = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(indexHtml)) {
      sendStatic(req, res, indexHtml);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  sendStatic(req, res, filePath);
}

// Builds the single (req, res) request listener bound to a shared db handle.
function createApp(db) {
  // Shared LLM-provider config surface: the encrypted key store + a db-bound accessor for
  // the persisted (non-secret) provider selection. Both are handed to the Settings router
  // (so an operator can configure a provider) AND to the agent router (so reasoning resolves
  // the selected provider and fails loud when unconfigured — docs/architecture/llm-provider-architecture.md
  // §7). One instance each, shared, so a key saved via Settings is the same one reasoning reads.
  const secretStore = settings.secrets.createSecretStore();
  const settingsAccessor = { get: (key) => settings.appSettings.get(db, key) };

  // Credential-verified session layer (docs/specs/auth-session-contract.md): POST /api/v1/login,
  // GET /api/v1/session, POST /api/v1/logout. This REPLACES the old client-trusting
  // /api/login|/api/logout|/api/me mint — role/businessId now come only from the stored
  // user row, never from request input. auth.attachAuth (below) resolves req.auth from the
  // signed cookie this handler sets; GET /api/v1/session just reports that resolved actor.
  const handleUsers = users.createHandler(db);
  const handleBusinesses = businesses.createHandler(db);
  const handleGoals = goals.createHandler(db);
  const handleAchievements = achievements.createHandler(db);
  const handleJobs = jobs.createHandler(db, { settings: settingsAccessor, secrets: secretStore });
  const handleWhatsappTemplates = whatsappTemplates.createHandler(db);
  const handleEmailTemplatePreviews = emailTemplatePreviews.createHandler();
  const handleBusinessOnboarding = businessOnboarding.createHandler(db);
  const handleSheetSyncs = sheetSyncs.createHandler(db);
  const handleSystemJobs = systemJobs.createHandler(db);
  const handleRmPortal = rmPortal.createHandler(db);
  const handleMe = me.createRequestHandler(db);
  const handleProducts = createProductsHandler(db);
  const handleAgent = agent.createAgentHandler(db, { settings: settingsAccessor, secrets: secretStore });
  const handleAgentPlans = agentPlans.createPlansAndFeedbackHandler(db);
  const handleDashboard = dashboard.createDashboardHandler(db);
  const handleSettings = settings.createHandler(db, secretStore);
  const handleDataSourceCredentials = dataSourceCredentials.createHandler(db, secretStore);
  const handleVoiceCall = voiceCallHttp.createHandler(db);
  const handleAudit = audit.createHandler(db);
  const handleWorkspace = workspace.createHandler(db, { secrets: secretStore, settings: settingsAccessor });
  const handleLoginDay = loginDay.createHandler(db);
  const handleVoxbotLookup = voxbotHttp.createHandler(db);
  const handleToday = today.createHandler(db);
  const handleAgentDecisions = productAgentsHttp.createHandler(db);
  const handleLeaderReport = leaderReportHttp.createHandler(db);
  const handleRmMails = rmMailsHttp.createHandler(db);
  const handleMailReply = mailReply.createHandler(db);
  const handleConsent = consent.createHandler(db);
  const handleActivity = activity.createHandler(db);
  const handleInstructions = instructions.createHandler(db);
  const handleWelcome = welcome.createHandler(db);
  const handleLeaders = leaders.createHandler(db);
  const handleInbox = inbox.createHandler(db);
  const handleAgentsOverview = agentsOverview.createHandler(db);
  const handleCommission = commission.createHandler(db);
  const handleAreaWatch = areaWatch.createHandler(db, { runClaude: () => require('./areaWatch/scheduler').runnerFor(db) });
  const handleBusinessSettings = businessSettings.createHandler(db);
  const handleDemo = demo.createHandler(db);
  const handleUsage = usage.createHandler(db);
  const handleSchedule = schedule.createHandler(db);
  const handleConnectors = connectors.createHandler(db);
  const handleProductProjection = productProjection.createHandler(db);
  const handleSourceSync = sourceSync.createHandler(db);
  const handleOrg = orgApi.createHandler(db);

  async function apiRoutes(req, res, url) {
    const p = url.pathname;

    // --- health ---
    // Session routes (/api/v1/login|session|logout) are served by the mounted users
    // handler (createApp above), not here — the old client-trusting /api/login|logout|me
    // mint has been removed (docs/specs/auth-session-contract.md §7).
    if (p === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true }), true;
    }

    return false;
  }

  const limiter = createRateLimiter();

  return async function handle(req, res) {
    try {
      applySecurityHeaders(req, res);
      compress.attach(req, res);
      auth.attachAuth(req, db);
      const url = new URL(req.url, 'http://internal');
      const p = url.pathname;

      // Fair-share limit per caller (rateLimit.js): one noisy client must not starve the single-threaded server.
      if (p.startsWith('/api/')) {
        const lim = limiter.check(req);
        if (!lim.ok) {
          res.setHeader('Retry-After', String(lim.retryAfterSec));
          return void sendJson(res, 429, { error: { code: 'rate_limited', message: `Too many requests — please wait ${lim.retryAfterSec} seconds and try again.` } });
        }
      }

      if (p.startsWith('/api/')) {
        // Session routes first — login must be reachable with no cookie, and the users
        // handler reads its own request stream (call before any body-consuming route).
        if (await handleUsers(req, res)) return;

        // An RM account may only use the RM portal routes (see rmGate.js).
        if (isBlockedForRm(req.auth, p)) {
          return void sendJson(res, 403, { error: { code: 'forbidden', message: 'This account can only use the RM portal.' } });
        }

        // A Workspace guest (invited by email, no TARA login) may only use the Workspace (see guestGate.js).
        if (isBlockedForGuest(req.auth, p)) {
          return void sendJson(res, 403, { error: { code: 'forbidden', message: 'This link only opens your Workspace conversation.' } });
        }

        // A login made by an admin is closed until its owner chooses their own password (session, logout and /password are served above).
        if (req.auth && req.auth.userId && require('./entities/users/controller').mustChange(db, req.auth.userId)) {
          return void sendJson(res, 403, { error: { code: 'must_change_password', message: 'Please choose your own password first.' } });
        }

        // A view-only leader login may read but not change anything, except writing an instruction to an agent (see viewerGate.js).
        if (isBlockedForViewer(req.auth, req.method, p)) {
          return void sendJson(res, 403, { error: { code: 'view_only', message: 'This is a view-only login. To ask for a change, write an instruction to the agent.' } });
        }
        // ...and what it may read, it reads as its own business's admin would (see viewerGate.readerAuth)
        // (both names: older entity routers read req.actor, newer ones req.auth)
        if (req.auth && req.auth.role === 'standard_user') { const r = readerAuth(req.auth, req.method, p); if (req.actor === req.auth || (req.actor && req.actor.role === 'standard_user')) req.actor = r; req.auth = r; }

        // Entity routers (each reads the request stream itself; call before body-consuming routes).
        if (p.startsWith(ME_PREFIX)) return void (await handleMe(req, res));
        // agent-plans/agent-feedback/jobs BEFORE the agent router: '/api/v1/agent-plans'
        // is a string-prefix match on AGENT_PREFIX ('/api/v1/agent') too, so it must claim
        // its routes first or the agent router's own 404 would swallow them.
        if (await handleAgentPlans(req, res)) return;
        if (await handleVoiceCall(req, res)) return;
        // The voice AI's per-call lookup: public, the call's secret token is the only credential (see loginDay/lookup.js).
        if (await handleVoxbotLookup(req, res)) return;
        // The "Reply to TARA" page from a mail: public, the signed link is the only credential (see mailReply/index.js).
        if (await handleMailReply(req, res)) return;
        if (p.startsWith(AGENT_PREFIX)) { if (await handleAgent(req, res)) return; }
        if (await handleDashboard(req, res)) return;
        if (p.startsWith(settings.BASE_PATH)) { if (await handleSettings(req, res)) return; }
        if (p.startsWith(dataSourceCredentials.BASE_PATH)) { if (await handleDataSourceCredentials(req, res)) return; }
        if (p.startsWith(audit.BASE_PATH)) { if (await handleAudit(req, res)) return; }
        if (p.startsWith(workspace.BASE_PATH)) { if (await handleWorkspace(req, res)) return; }
        if (p.startsWith(loginDay.BASE_PATH)) { if (await handleLoginDay(req, res)) return; }
        if (p === today.BASE_PATH) { if (await handleToday(req, res)) return; }
        if (p === productAgentsHttp.BASE_PATH) { if (await handleAgentDecisions(req, res)) return; }
        if (p === leaderReportHttp.BASE_PATH) { if (await handleLeaderReport(req, res)) return; }
        if (p === rmMailsHttp.BASE_PATH) { if (await handleRmMails(req, res)) return; }
        if (p === consent.BASE_PATH) { if (await handleConsent(req, res)) return; }
        if (p === activity.BASE_PATH) { if (await handleActivity(req, res)) return; }
        if (p === instructions.BASE_PATH) { if (await handleInstructions(req, res)) return; }
        if (p === welcome.BASE_PATH) { if (await handleWelcome(req, res)) return; }
        if (p === leaders.BASE_PATH) { if (await handleLeaders(req, res)) return; }
        if (inbox.matches(p)) { if (await handleInbox(req, res)) return; }
        if (agentsOverview.matches(p)) { if (await handleAgentsOverview(req, res)) return; }
        if (areaWatch.matches(p)) { if (await handleAreaWatch(req, res)) return; }
        if (commission.matches(p)) { if (await handleCommission(req, res)) return; }
        if (p === businessSettings.BASE_PATH) { if (await handleBusinessSettings(req, res)) return; }
        if (p === demo.BASE_PATH) { if (await handleDemo(req, res)) return; }
        if (p === usage.BASE_PATH) { if (await handleUsage(req, res)) return; }
        if (p === schedule.BASE_PATH) { if (await handleSchedule(req, res)) return; }
        if (p === connectors.BASE_PATH) { if (await handleConnectors(req, res)) return; }
        if (p === productProjection.BASE_PATH) { if (await handleProductProjection(req, res)) return; }
        if (p === sourceSync.BASE_PATH || p.startsWith(`${sourceSync.BASE_PATH}/`)) { if (await handleSourceSync(req, res)) return; }
        if (p === orgApi.BASE_PATH || p.startsWith(`${orgApi.BASE_PATH}/`)) { if (await handleOrg(req, res)) return; }
        if (await handleBusinesses(req, res)) return;
        if (await handleGoals(req, res)) return;
        if (await handleAchievements(req, res)) return;
        if (await handleJobs(req, res)) return;
        if (await handleWhatsappTemplates(req, res)) return;
        if (await handleEmailTemplatePreviews(req, res)) return;
        if (await handleBusinessOnboarding(req, res)) return;
        if (await handleSheetSyncs(req, res)) return;
        if (await handleSystemJobs(req, res)) return;
        if (await handleRmPortal(req, res)) return;
        if (await handleProducts(req, res)) return;

        // App-level routes (login / payments / messaging / health).
        if (await apiRoutes(req, res, url)) return;

        return sendJson(res, 404, { error: { code: 'not_found', message: 'No such API route.' } });
      }

      serveStatic(req, res);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, err.statusCode || 500, { error: { code: 'internal_error', message: err.message } });
      }
    }
  };
}

module.exports = { createApp };
