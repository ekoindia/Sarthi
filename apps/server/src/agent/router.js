'use strict';

// HTTP router that MOUNTS the agent-planning engine into the assembled app
// (agent-engine-architecture.md §11 extraction seam). It hydrates an in-memory
// data-store from the live SQLite tables (the same snake_case columns the store and
// engine already speak — see ports/dataStore.js), runs the real planner/engine, and
// returns the produced AgentPlans / daily-plan.v1 export.
//
// Reasoning is routed through the operator-selected LLM provider: app.js injects
// { settings, secrets } (the persisted selection accessor + encrypted key store) into
// createAgentHandler, and these are threaded into every planGoal / AgentEngine call. When
// no provider is configured the planner writes a `failed` plan with reason
// `provider_not_configured` — it never silently downgrades (llm-provider-architecture.md §7).

const agent = require('./index');
const whatsappExport = require('./whatsappExport');
const agentFeed = require('../jobs/agentFeed/feed');
const agentChat = require('../jobs/agentFeed/chat');
const agentReply = require('../jobs/agentFeed/reply');
const agentEval = require('../jobs/agentEval/eval');
const emailExport = require('./emailExport');
const sheetSnapshot = require('../jobs/sheetSnapshot/runner');
const opsWatchdog = require('../jobs/opsWatchdog/runner');
const growthScoring = require('../jobs/growthScoring/runner');
const rmPlan = require('../jobs/rmPlan/runner');
const commissionForecast = require('../jobs/commissionForecast/runner');
const opportunities = require('../jobs/opportunities/runner');
const rmPlanner = require('../jobs/rmPlan/planner');
// Shared list-scoping (operator may name any business; business_admin is
// pinned to their own) — the SAME resolver plansRouter.js/dashboard use for
// the Plan Review Queue's own business picker. Imported from its original
// home (not from ./plansRouter, which itself requires THIS file — a
// require('./plansRouter') here would be circular).
const { resolveListBusinessScope } = require('../entities/goals/auth');

const BASE = '/api/v1/agent';

// Thrown by resolveScopeBusinessId when a caller tries to resolve a business they
// are not a member of, or omits a business scope they cannot default. Mirrors the
// ApiError shape (status + code) so the route catch renders the api-contract §0.6 wire form.
class AuthorizationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuthorizationError';
    this.status = 403;
    this.code = code; // 'forbidden' | 'business_scope_required'
  }
}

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

function today() {
  return new Date().toISOString().slice(0, 10);
}

// Data store the planner/engine read and write through for this request — the real
// SQLite-backed adapter (agent-engine-architecture.md §11 extraction seam), so an
// AgentPlan/Nudge/AgentFeedback produced by /plan, /sweep, or /agent-feedback actually
// persists in agent_plan/nudge/agent_feedback rather than living only in this request's
// response body. Always scoped to exactly one business — there is no load-everything
// path. Defense in depth: a falsy businessId is a caller bug, not a signal to load all
// tenants, so it hard-fails rather than silently enumerating.
function openStore(db, businessId, actorId) {
  if (!businessId) throw new Error('openStore requires a businessId');
  return new agent.SqliteAgentDataStore(db, businessId, actorId);
}

// Deny-by-default business scoping. A caller may only resolve a business they are an
// explicit member of; an absent/null scope defaults to the caller's own membership and
// NEVER means "all businesses". Always returns a concrete businessId string, or throws
// an AuthorizationError — so hydrateStore's single-tenant path is the only one reachable.
//
// Membership anchor (security-scope-isolation.md §2): the session actor's own businessId.
//   business_admin — member of exactly actor.businessId (pinned at session creation).
//   operator       — actor.businessId is null → member of nothing here → denied.
function resolveScopeBusinessId(actor, requested) {
  const own = actor && actor.businessId != null ? String(actor.businessId) : null;
  const asked = requested == null || requested === '' ? null : String(requested);

  if (asked != null) {
    // (a)/(b) — an explicit id is honored only if the caller is a member of it.
    if (own != null && asked === own) return asked;
    throw new AuthorizationError('forbidden', `businessId '${asked}' is outside your scope`);
  }
  // (c)/(d) — no id requested: scope to own membership, or deny (never "all").
  if (own != null) return own;
  throw new AuthorizationError(
    'business_scope_required',
    'A businessId within your scope is required'
  );
}

// `deps` = { settings, secrets } injected by the app-bootstrap (app.js): the persisted
// provider selection accessor + the encrypted key store. They are threaded into every
// planGoal / AgentEngine call so reasoning runs through the operator-selected LLM provider
// and fails loud when none is configured (llm-provider-architecture.md §7) — never a silent
// deterministic downgrade. Absent (pure library/unit use), the planner uses the explicit
// offline provider.
function createAgentHandler(db, deps = {}) {
  const reasoningDeps = { settings: deps.settings || null, secrets: deps.secrets || null };
  // Freshness is read-time and measured against the operator-set cadence (the same
  // `context_refresh.cadence` app_setting the scheduler reads). With no settings surface
  // wired, or nothing configured, 'off' means "nothing to be late against" — never "stale".
  const getCadence = () => {
    try {
      return (deps.settings && deps.settings.get('context_refresh.cadence')) || 'off';
    } catch {
      return 'off';
    }
  };
  return async function handleAgent(req, res) {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;
    if (!p.startsWith(BASE)) return false;

    if (!req.auth) {
      sendJson(res, 401, { error: { code: 'unauthorized', message: 'Sign in first.' } });
      return true;
    }
    const actor = req.auth;

    try {
      // Plan a single goal → returns the fresh AgentPlan (or a skip decision).
      if (p === `${BASE}/plan` && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.goalId) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'goalId is required.' } });
          return true;
        }
        const store = openStore(db, resolveScopeBusinessId(actor, body.businessId), actor.userId);
        const asOf = body.asOf || today();
        const result = await agent.planGoal(store, body.goalId, { asOf, ...reasoningDeps });
        sendJson(res, 200, { result });
        return true;
      }

      // Daily sweep: (re)plan every active goal in scope for the given date.
      if (p === `${BASE}/sweep` && req.method === 'POST') {
        const body = await readBody(req);
        const businessId = resolveScopeBusinessId(actor, body.businessId);
        const store = openStore(db, businessId, actor.userId);
        const engine = new agent.AgentEngine({ store, ...reasoningDeps });
        const results = await engine.dailySweep(body.asOf || today());
        sendJson(res, 200, {
          planned: results.length,
          plans: results.filter((r) => r.plan).map((r) => r.plan),
          results,
        });
        return true;
      }

      // Trigger a Context Refresh (Feature 1 — the "Run now" / "Refresh now" HTTP face over
      // the single AgentEngine#refreshContext path, API-CONTRACT-CHANGE §2.2). Bounded scopes
      // (business, micro_entrepreneur) run synchronously and return the run tally, mirroring
      // /agent/sweep's synchronous-regardless-of-count precedent. Tenant isolation reuses the
      // same deny-by-default resolveScopeBusinessId as every other agent route.
      if (p === `${BASE}/context-refresh` && req.method === 'POST') {
        const body = await readBody(req);
        const scope = body.scope || (body.micro_entrepreneur_id ? 'micro_entrepreneur' : 'business');
        if (scope === 'platform') {
          // Platform-wide refresh enumerates every Business and is driven by the in-process
          // scheduler (assembly layer), not this single-Business route.
          sendJson(res, 400, {
            error: { code: 'bad_request', message: 'Platform-scope refresh runs via the scheduler, not this route.' },
          });
          return true;
        }
        const businessId = resolveScopeBusinessId(actor, body.business_id);
        const store = openStore(db, businessId, actor.userId);
        const engine = new agent.AgentEngine({ store, ...reasoningDeps });
        try {
          const run = await engine.refreshContext(body.asOf || today(), {
            scope,
            businessId,
            meId: body.micro_entrepreneur_id || null,
            trigger: 'manual',
            triggeredBy: actor.userId,
          });
          // Freshened context marked goals dirty — re-plan them now so the operator sees the
          // grounded plans update in the same round-trip.
          const results = await engine.drain(body.asOf || today());
          sendJson(res, 200, { run, replanned: results.filter((r) => r.plan).length });
        } catch (err) {
          if (err.code === 'refresh_in_progress') {
            sendJson(res, 409, { error: { code: err.code, message: err.message } });
            return true;
          }
          throw err;
        }
        return true;
      }

      // What the agent KNOWS about each partner, and what it would cite (contextView.js).
      // The read counterpart to POST /agent/context-refresh: the refresh job writes the
      // snapshot, this returns the assembled context — background profile facts, the derived
      // snapshot, the 8-field completeness score with named gaps, freshness, and the evidence
      // chips the planner grounds a nudge in. Computed with the planner's own domain functions
      // so the numbers here and the numbers a plan was built from cannot drift apart.
      if (p === `${BASE}/context` && req.method === 'GET') {
        const businessId = resolveScopeBusinessId(actor, url.searchParams.get('businessId'));
        const store = openStore(db, businessId, actor.userId);
        const asOf = url.searchParams.get('asOf') || today();
        const meId = url.searchParams.get('micro_entrepreneur_id');
        const cadence = getCadence();
        if (meId) {
          const me = store.getMe(meId);
          if (!me) {
            sendJson(res, 404, { error: { code: 'not_found', message: 'No such micro-entrepreneur.' } });
            return true;
          }
          const goals = store.listActiveGoals({ micro_entrepreneur_id: meId }).filter((g) => g.micro_entrepreneur_id === meId);
          sendJson(res, 200, { context: agent.buildMeContext(store, me, goals, { asOf, cadence }) });
          return true;
        }
        sendJson(res, 200, {
          as_of: asOf,
          cadence,
          contexts: agent.listBusinessContext(store, { asOf, cadence }),
        });
        return true;
      }

      // Recent Context Refresh run history for the caller's Business (Settings card / audit).
      if (p === `${BASE}/context-refresh/runs` && req.method === 'GET') {
        const businessId = resolveScopeBusinessId(actor, url.searchParams.get('businessId'));
        const store = openStore(db, businessId, actor.userId);
        const limit = Number(url.searchParams.get('limit')) || 5;
        sendJson(res, 200, { runs: store.listContextRefreshRuns({ limit }) });
        return true;
      }

      // Today's daily-plan.v1 .md export (plans the active goals first, then renders).
      if (p === `${BASE}/daily-export` && req.method === 'GET') {
        const businessId = resolveScopeBusinessId(actor, url.searchParams.get('businessId'));
        const planDate = url.searchParams.get('date') || today();
        const store = openStore(db, businessId, actor.userId);
        const engine = new agent.AgentEngine({ store, ...reasoningDeps });
        await engine.dailySweep(planDate);
        const out = engine.generateExport({
          planDate,
          scope: 'business',
          businessId,
        });
        sendJson(res, 200, {
          export: out.export,
          markdown: out.markdown,
          checksum: out.checksum,
          totals: out.totals,
        });
        return true;
      }

      // Today's (or a named date's) WhatsApp Nudges, handed off as a
      // downloadable .xlsx (name/phone/message) for the operator's own
      // external WhatsApp sending platform. Claims each exported Nudge
      // (status -> 'included_in_export') so TARA's own internal sender
      // never also sends the same message to the same real person.
      if (p === `${BASE}/whatsapp-export` && req.method === 'GET') {
        // This route is a single-business file export (one .xlsx per
        // business), so it needs the SAME list-scoping a Platform Operator
        // already uses to browse the Plan Review Queue itself
        // (entities/goals/auth.js#resolveListBusinessScope — an operator may
        // name any business, not just one they're a formal "member" of;
        // that broader operator access is exactly why the Review Queue's
        // own business picker already works this way) rather than
        // resolveScopeBusinessId's single-tenant-app membership check.
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, {
            error: { code: 'bad_request', message: 'Name exactly one businessId to export its WhatsApp list.' },
          });
          return true;
        }
        const businessId = scope.businessIds[0];
        const date = url.searchParams.get('date') || today();
        const { rows, skipped } = whatsappExport.buildWhatsAppExportRows(db, businessId, date);
        if (rows.length === 0) {
          sendJson(res, 200, {
            exported: 0,
            skipped: skipped.length,
            message: 'No WhatsApp Nudges are ready to export for this date (either none are planned, or none have a phone number on file).',
          });
          return true;
        }
        const buffer = await whatsappExport.buildWhatsAppExportWorkbook(rows);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="whatsapp-nudges-${date}.xlsx"`,
          'X-Exported-Count': String(rows.length),
          'X-Skipped-Count': String(skipped.length),
        });
        res.end(Buffer.from(buffer));
        return true;
      }

      // Re-download of a date's ALREADY-exported WhatsApp Nudges (status
      // 'included_in_export') — read-only, never claims/mutates anything,
      // safe to call any number of times. For when the real .xlsx from
      // whatsapp-export above didn't reach the operator (dropped
      // connection, or a verification call that consumed the claim without
      // saving the response).
      if (p === `${BASE}/whatsapp-export/already-exported` && req.method === 'GET') {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, {
            error: { code: 'bad_request', message: 'Name exactly one businessId to re-download its already-exported WhatsApp list.' },
          });
          return true;
        }
        const businessId = scope.businessIds[0];
        const date = url.searchParams.get('date') || today();
        const rows = whatsappExport.listAlreadyExportedRows(db, businessId, date);
        if (rows.length === 0) {
          sendJson(res, 200, { exported: 0, message: 'No already-exported WhatsApp Nudges found for this date.' });
          return true;
        }
        const buffer = await whatsappExport.buildWhatsAppExportWorkbook(rows);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="whatsapp-nudges-${date}.xlsx"`,
          'X-Exported-Count': String(rows.length),
        });
        res.end(Buffer.from(buffer));
        return true;
      }

      // Growth scoring (jobs/growthScoring) — month-on-month revenue status
      // (Grow/Stable/Degrow) at every level, leagues, and the two-decline
      // tripwire escalations. GET /growth?businessId&level&parent&month,
      // GET /growth/escalations, GET /growth/trend?level&key, POST /growth/run.
      if (p.startsWith(`${BASE}/growth`) && ['GET', 'POST'].includes(req.method)) {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const businessId = scope.businessIds[0];
        const sub = p.slice(`${BASE}/growth`.length);
        const metric = url.searchParams.get('metric') || 'commission';
        if (!growthScoring.METRICS.includes(metric)) {
          sendJson(res, 422, { error: { code: 'validation_error', message: 'metric must be commission or activity.' } });
          return true;
        }
        if (sub === '/run' && req.method === 'POST') {
          sendJson(res, 200, growthScoring.runGrowthScoring(db, { businessId, trigger: 'manual' }));
          return true;
        }
        if (sub === '/escalations' && req.method === 'GET') {
          sendJson(res, 200, { escalations: growthScoring.openEscalations(db, businessId, url.searchParams.get('metric') || null) });
          return true;
        }
        if (sub === '/trend' && req.method === 'GET') {
          const level = url.searchParams.get('level');
          const key = url.searchParams.get('key');
          if (!level || !key) {
            sendJson(res, 422, { error: { code: 'validation_error', message: 'level and key are required.' } });
            return true;
          }
          sendJson(res, 200, { trend: growthScoring.trend(db, businessId, metric, level, key) });
          return true;
        }
        if (sub === '' && req.method === 'GET') {
          const months = growthScoring.availableMonths(db, businessId, metric);
          const month = url.searchParams.get('month') || (months[0] || {}).month || null;
          const level = url.searchParams.get('level') || 'circle';
          if (!['business', 'circle', 'district', 'csp', 'rm'].includes(level)) {
            sendJson(res, 422, { error: { code: 'validation_error', message: 'level must be business, circle, district, csp or rm.' } });
            return true;
          }
          const nodes = month ? growthScoring.listNodes(db, businessId, { metric, month, level, parent: url.searchParams.get('parent'), rm: url.searchParams.get('rm') }) : [];
          const summary = month ? growthScoring.listNodes(db, businessId, { metric, month, level: 'business' })[0] || null : null;
          sendJson(res, 200, { metric, month, months: months.map((m) => m.month), last_run: growthScoring.latestRun(db, businessId), summary, nodes });
          return true;
        }
      }

      // RM daily plan (jobs/rmPlan) — admin view of every RM's target and call
      // progress for a day, a manual regenerate, and the holiday calendar (Sundays
      // are always off; declared holidays are excluded from daily targets).
      //   GET  /rm-plan?businessId&date     POST /rm-plan/run
      //   POST /holidays {date,name}        POST /holidays/remove {date}
      if (p === `${BASE}/rm-plan` || p === `${BASE}/rm-plan/run` || p === `${BASE}/holidays` || p === `${BASE}/holidays/remove`) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') || (body && body.businessId) });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const businessId = scope.businessIds[0];
        const date = url.searchParams.get('date') || rmPlanner.istDate(Date.now());
        if (p === `${BASE}/rm-plan` && req.method === 'GET') {
          sendJson(res, 200, rmPlan.overview(db, { businessId, date }));
          return true;
        }
        if (p === `${BASE}/rm-plan/run` && req.method === 'POST') {
          sendJson(res, 200, rmPlan.runRmPlan(db, { businessId, trigger: 'manual' }));
          return true;
        }
        if (p === `${BASE}/holidays` && req.method === 'POST') {
          const r = rmPlan.addHoliday(db, { businessId, date: body.date, name: body.name, actor: actor && actor.userId });
          sendJson(res, r.error ? 422 : 200, r.error ? { error: { code: 'validation_error', message: r.error } } : r);
          return true;
        }
        if (p === `${BASE}/holidays/remove` && req.method === 'POST') {
          sendJson(res, 200, rmPlan.removeHoliday(db, { businessId, date: body.date }));
          return true;
        }
      }

      // Agent effectiveness through the mapping (jobs/agentEval).
      //   GET /eval?businessId&level&parent   GET /eval/node?businessId&level&key   POST /eval/run
      if (p === `${BASE}/eval` || p === `${BASE}/eval/node` || p === `${BASE}/eval/run`) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') || (body && body.businessId) });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const businessId = scope.businessIds[0];
        if (p === `${BASE}/eval` && req.method === 'GET') {
          const level = url.searchParams.get('level') || 'lho';
          if (!['business', 'lho', 'rbo', 'branch', 'rm', 'csp'].includes(level)) {
            sendJson(res, 400, { error: { code: 'bad_request', message: 'Unknown level.' } });
            return true;
          }
          sendJson(res, 200, agentEval.overview(db, { businessId, level, parent: url.searchParams.get('parent'), rm: url.searchParams.get('rm') }));
          return true;
        }
        if (p === `${BASE}/eval/node` && req.method === 'GET') {
          const d = agentEval.nodeDetail(db, { businessId, level: url.searchParams.get('level'), key: url.searchParams.get('key') });
          sendJson(res, d ? 200 : 404, d || { error: { code: 'not_found', message: 'No evaluation for that node yet.' } });
          return true;
        }
        if (p === `${BASE}/eval/run` && req.method === 'POST') {
          sendJson(res, 200, agentEval.runAgentEval(db, { businessId, trigger: 'manual' }));
          return true;
        }
      }

      // Feed agent: the operator hands the agent a message and picks CSPs by RM hierarchy.
      //   GET /feed/hierarchy?businessId   GET /feed?businessId   POST /feed {businessId,message,meIds,rms}
      if (p === `${BASE}/feed/hierarchy` || p === `${BASE}/feed` || p === `${BASE}/feed/csp` || p === `${BASE}/feed/chat` || p === `${BASE}/feed/messages` || p === `${BASE}/feed/effect` || p === `${BASE}/feed/trace`) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') || (body && body.businessId) });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const businessId = scope.businessIds[0];
        if (p === `${BASE}/feed/csp` && req.method === 'GET') {
          const r = agentChat.agentsFor(db, businessId, url.searchParams.get('meId'));
          sendJson(res, r ? 200 : 404, r || { error: { code: 'not_found', message: 'Unknown CSP.' } });
          return true;
        }
        if (p === `${BASE}/feed/trace` && req.method === 'GET') {
          // how a fed message passed down the hierarchy, step by step: for one feed (every CSP it reached) or for one CSP (every feed that reached it)
          const feedId = url.searchParams.get('feedId');
          const meId = url.searchParams.get('meId');
          const me = meId ? db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ? AND business_id = ?').get(meId, businessId) : null;
          if (meId && !me) { sendJson(res, 404, { error: { code: 'not_found', message: 'Unknown CSP.' } }); return true; }
          sendJson(res, 200, require('../org/feedHops').traceFeed(db, { businessId, feedId: feedId || null, cspCode: me ? me.external_ref : null }));
          return true;
        }
        if (p === `${BASE}/feed/effect` && req.method === 'GET') {
          const r = agentEval.agentEffectForCsp(db, { businessId, meId: url.searchParams.get('meId') });
          sendJson(res, r ? 200 : 404, r || { error: { code: 'not_found', message: 'Unknown CSP.' } });
          return true;
        }
        if (p === `${BASE}/feed/messages` && req.method === 'GET') {
          const r = agentChat.messagesFor(db, businessId, url.searchParams.get('meId'));
          sendJson(res, r ? 200 : 404, r || { error: { code: 'not_found', message: 'Unknown CSP.' } });
          return true;
        }
        if (p === `${BASE}/feed/chat` && req.method === 'GET') {
          const t = agentChat.thread(db, businessId, url.searchParams.get('meId'), url.searchParams.get('agent'));
          sendJson(res, t ? 200 : 404, t ? { messages: t } : { error: { code: 'not_found', message: 'Unknown CSP or agent.' } });
          return true;
        }
        if (p === `${BASE}/feed/chat` && req.method === 'POST') {
          const r = agentChat.post(db, { businessId, meId: body.meId, agentKey: body.agent, message: body.message, actor: actor && actor.userId });
          // the agent answers from the real numbers; a failure here must not lose the saved note
          let reply = null;
          if (!r.error) {
            try {
              // a shared agent (LHO, RBO, branch, RM) lets the Claude CLI decide what to pass down; without it the plain word rules answer
              const get = deps.settings && deps.settings.get ? (k) => deps.settings.get(k) : () => null;
              const runLlm = get('llm.claude_cli.path') || get('workspace.llm') === 'claude_cli' || get('llm.provider') === 'claude_cli' ? require('../workspace/cliLlm').createCliLlm({ settings: deps.settings, spawn: deps.spawn }) : null;
              reply = await agentReply.respondAi(db, { businessId, meId: body.meId, agentKey: body.agent, message: body.message, actor: actor && actor.userId }, { runLlm });
            } catch (err) {
              console.error('agentFeed: reply failed', err);
            }
          }
          sendJson(res, r.error ? 422 : 200, r.error ? { error: { code: 'validation_error', message: r.error } } : { ...r, reply });
          return true;
        }
        if (p === `${BASE}/feed/hierarchy` && req.method === 'GET') {
          sendJson(res, 200, agentFeed.hierarchy(db, businessId));
          return true;
        }
        if (p === `${BASE}/feed` && req.method === 'GET') {
          sendJson(res, 200, { feeds: agentFeed.listFeeds(db, businessId) });
          return true;
        }
        if (p === `${BASE}/feed` && req.method === 'POST') {
          const r = agentFeed.createFeed(db, { businessId, message: body.message, meIds: body.meIds, rms: body.rms, actor: actor && actor.userId });
          sendJson(res, r.error ? 422 : 200, r.error ? { error: { code: 'validation_error', message: r.error } } : r);
          return true;
        }
      }

      // Commission Forecast (jobs/commissionForecast) — the estimate for months SBI has not
      // posted yet (day by day), the running month's projection, and how past estimates did
      // once the real commission arrived. GET /forecast?businessId, POST /forecast/run.
      if (p === `${BASE}/forecast` || p === `${BASE}/forecast/run`) {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const businessId = scope.businessIds[0];
        if (p === `${BASE}/forecast` && req.method === 'GET') {
          sendJson(res, 200, commissionForecast.overview(db, { businessId }));
          return true;
        }
        if (p === `${BASE}/forecast/run` && req.method === 'POST') {
          sendJson(res, 200, commissionForecast.runCommissionForecast(db, { businessId, trigger: 'manual' }));
          return true;
        }
      }

      // Month pace (org/monthPace) — this month against the same days of last month, from the daily SBI numbers, with every reason the data shows.
      if (p === `${BASE}/month-pace` && req.method === 'GET') {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        sendJson(res, 200, require('../org/monthPace').compute(db, scope.businessIds[0], { circle: url.searchParams.get('circle') || null }));
        return true;
      }

      // Opportunity Engine (jobs/opportunities) — every lever in the data that could move the business
      // toward Rs 1 crore, valued in rupees and ranked, with who works each. GET /opportunities, POST /opportunities/run.
      if (p === `${BASE}/opportunities` || p === `${BASE}/opportunities/run`) {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        if (p === `${BASE}/opportunities` && req.method === 'GET') {
          sendJson(res, 200, opportunities.overview(db, { businessId: scope.businessIds[0] }));
          return true;
        }
        if (p === `${BASE}/opportunities/run` && req.method === 'POST') {
          sendJson(res, 200, opportunities.runOpportunities(db, { businessId: scope.businessIds[0], trigger: 'manual' }));
          return true;
        }
      }

      // Ops Watchdog agent — current findings (GET), an immediate extra run
      // (POST /watchdog/run), and the external sender's run report
      // (POST /send-report: the delivery confirmation TARA never had).
      if (p === `${BASE}/watchdog` && req.method === 'GET') {
        sendJson(res, 200, opsWatchdog.getStatus(db));
        return true;
      }
      if (p === `${BASE}/watchdog/run` && req.method === 'POST') {
        sendJson(res, 200, opsWatchdog.runOpsWatchdog(db));
        return true;
      }
      if (p === `${BASE}/send-report` && req.method === 'POST') {
        const body = await readBody(req);
        const scope = resolveListBusinessScope(actor, { business_id: body && body.businessId });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const channel = body.channel;
        const status = body.status;
        if (!['whatsapp', 'email'].includes(channel) || !['running', 'completed', 'aborted'].includes(status) || !/^\d{4}-\d{2}-\d{2}$/.test(String(body.run_date || ''))) {
          sendJson(res, 422, { error: { code: 'validation_error', message: 'channel, run_date (YYYY-MM-DD) and status (running|completed|aborted) are required.' } });
          return true;
        }
        const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
        const now = Date.now();
        let id = body.run_id && /^[0-9a-f-]{36}$/.test(String(body.run_id)) ? body.run_id : null;
        const existing = id ? db.prepare('SELECT id FROM external_send_run WHERE id = ? AND business_id = ?').get(id, scope.businessIds[0]) : null;
        if (existing) {
          db.prepare(
            'UPDATE external_send_run SET status = ?, claimed = COALESCE(?, claimed), sent = COALESCE(?, sent), failed = COALESCE(?, failed), unclassified = COALESCE(?, unclassified), detail = COALESCE(?, detail), updated_at = ?, finished_at = ? WHERE id = ?'
          ).run(status, n(body.claimed), n(body.sent), n(body.failed), n(body.unclassified), body.detail ? String(body.detail).slice(0, 500) : null, now, status === 'running' ? null : now, id);
        } else {
          id = require('node:crypto').randomUUID();
          db.prepare(
            'INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, unclassified, detail, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(id, scope.businessIds[0], channel, body.run_date, status, n(body.claimed), n(body.sent), n(body.failed), n(body.unclassified), body.detail ? String(body.detail).slice(0, 500) : null, now, now, status === 'running' ? null : now);
        }
        sendJson(res, 200, { run_id: id });
        return true;
      }

      // One CSP's full Calling Sheet snapshot (every non-empty column, see
      // jobs/sheetSnapshot + db/migrations/0048) — read-only reference data.
      if (p.startsWith(`${BASE}/csp-snapshot/`) && req.method === 'GET') {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Name exactly one businessId.' } });
          return true;
        }
        const ref = decodeURIComponent(p.slice(`${BASE}/csp-snapshot/`.length));
        const snap = sheetSnapshot.getSnapshot(db, scope.businessIds[0], ref);
        if (!snap) {
          sendJson(res, 404, { error: { code: 'not_found', message: 'No snapshot for that CSP.' } });
          return true;
        }
        sendJson(res, 200, snap);
        return true;
      }

      // Today's (or a named date's) email Nudges, handed off as a
      // downloadable .xlsx (name/email/subject/message) for an external
      // email-sending platform — same pattern as whatsapp-export above, for
      // channel='email' instead. Claims each exported Nudge (status ->
      // 'included_in_export') so TARA's own internal sender never also sends
      // the same message to the same real person.
      if (p === `${BASE}/email-export` && req.method === 'GET') {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, {
            error: { code: 'bad_request', message: 'Name exactly one businessId to export its email list.' },
          });
          return true;
        }
        const businessId = scope.businessIds[0];
        const date = url.searchParams.get('date') || today();
        // ?preview=1 builds the same list WITHOUT claiming anything, so a person can look at it first
        const preview = url.searchParams.get('preview') === '1';
        const { rows, skipped } = emailExport.buildEmailExportRows(db, businessId, date, Date.now(), { preview });
        if (rows.length === 0) {
          sendJson(res, 200, {
            exported: 0,
            skipped: skipped.length,
            message: 'No email Nudges are ready to export for this date (either none are planned, or none have an email on file).',
          });
          return true;
        }
        const buffer = await emailExport.buildEmailExportWorkbook(rows);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="email-nudges-${date}.xlsx"`,
          'X-Exported-Count': String(rows.length),
          'X-Skipped-Count': String(skipped.length),
          'X-Preview': preview ? '1' : '0',
        });
        res.end(Buffer.from(buffer));
        return true;
      }

      // Re-download of a date's ALREADY-exported email Nudges — read-only,
      // mirrors whatsapp-export/already-exported above exactly.
      if (p === `${BASE}/email-export/already-exported` && req.method === 'GET') {
        const scope = resolveListBusinessScope(actor, { business_id: url.searchParams.get('businessId') });
        if (scope.error || scope.all || !scope.businessIds || scope.businessIds.length !== 1) {
          sendJson(res, 400, {
            error: { code: 'bad_request', message: 'Name exactly one businessId to re-download its already-exported email list.' },
          });
          return true;
        }
        const businessId = scope.businessIds[0];
        const date = url.searchParams.get('date') || today();
        const rows = emailExport.listAlreadyExportedRows(db, businessId, date);
        if (rows.length === 0) {
          sendJson(res, 200, { exported: 0, message: 'No already-exported email Nudges found for this date.' });
          return true;
        }
        const buffer = await emailExport.buildEmailExportWorkbook(rows);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="email-nudges-${date}.xlsx"`,
          'X-Exported-Count': String(rows.length),
        });
        res.end(Buffer.from(buffer));
        return true;
      }

      // Real incident 2026-09-24/25: a /whatsapp-requeue-failed recovery
      // route and a /whatsapp-bulk-send auto-upload/auto-send route (calling
      // the user's own WABS platform directly) were added here and then
      // removed again — a mis-handled timeout on the bulk-send call led to
      // two real duplicate WhatsApp sends to real partners. Per explicit
      // user request, WhatsApp sending now happens ONLY through that
      // platform directly, never through this console — whatsapp-export
      // above (produce the .xlsx) remains the one WhatsApp-related thing
      // this console still does.

      sendJson(res, 404, { error: { code: 'not_found', message: 'No such agent route.' } });
      return true;
    } catch (err) {
      const status = err.status || err.statusCode || 400;
      const code = err.code || 'agent_error';
      sendJson(res, status, { error: { code, message: err.message } });
      return true;
    }
  };
}

module.exports = { createAgentHandler, BASE, resolveScopeBusinessId, AuthorizationError, openStore };
