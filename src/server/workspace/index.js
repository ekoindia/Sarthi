'use strict';

// Workspace HTTP surface (/api/v1/workspace/...). Pure controller functions return { status, body }; createHandler adapts them to
// Node's req/res.
//
// WHO: operators and business admins (with a TARA login), and "guests" — people invited by email who have no login and come in
// through an emailed link. A business admin only ever sees their own business; a guest only the conversations they were invited to.
//
// WHAT EACH PERSON CAN DO in a conversation is an access level chosen by whoever invites them (changeable later):
//   view     read the conversation, the agent's steps and its documents
//   ask      view + ask questions
//   suggest  ask + the agent may PROPOSE changes for them
//   full     suggest + approve / reject changes + invite and remove people      (needs a login; operators and the creator always)
// A guest can be given view / ask / suggest, never full: approving a change to a business needs a person with a login.

const businessesController = require('../entities/businesses/controller');
const usersRepo = require('../entities/users/repository');
const authModule = require('../auth');
const loginDay = require('../loginDay');
const loginDayStore = require('../loginDay/store');
const store = require('./store');
const attachmentsLib = require('./attachments');
const activity = require('../activity');
const consentStore = require('../consent/store');
const jobsRepo = require('../entities/jobs/repository');
const { runAgent } = require('./agent');
const { buildInviteEmail } = require('./inviteEmail');

const BASE_PATH = '/api/v1/workspace';
const MAX_MESSAGE_CHARS = 4000;
const MAX_MEMBERS = 10;
const ACCESS_LEVELS = ['view', 'ask', 'suggest', 'full'];
const GUEST_LEVELS = ['view', 'ask', 'suggest'];
const RANK = { view: 0, ask: 1, suggest: 2, full: 3 };
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/;

const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const ok = (body, status = 200) => ({ status, body });

const isGuest = (actor) => actor.role === 'workspace_guest';
const guestEmail = (actor) => String(actor.userId).replace(/^guest:/, '');
const can = (access, min) => access != null && RANK[access] >= RANK[min];

function gate(actor) {
  if (!actor || !actor.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (actor.role !== 'operator' && actor.role !== 'business_admin' && actor.role !== 'workspace_guest') {
    return err(403, 'forbidden', 'The Workspace is for operators, business admins and invited guests.');
  }
  return null;
}

function canSeeBusiness(actor, businessId) {
  return actor.role === 'operator' || (actor.role === 'business_admin' && actor.businessId === businessId);
}

// The access level this person has in this conversation, or null when they have none.
function accessFor(db, actor, s) {
  if (!s) return null;
  if (isGuest(actor)) return s.business_id ? store.guestAccess(db, guestEmail(actor), s.id) : null;
  if (s.business_id ? !canSeeBusiness(actor, s.business_id) : actor.role !== 'operator') return null;
  if (actor.role === 'operator' || s.created_by === actor.userId) return 'full';
  if (store.isMember(db, s.id, actor.userId)) return store.memberAccess(db, s.id, actor.userId) || 'full';
  return null;
}

// -> { s, access } or null. The one door every conversation-level call goes through.
function open(db, actor, id) {
  const s = store.getSession(db, id);
  const access = accessFor(db, actor, s);
  return access ? { s, access } : null;
}

function membersView(db, id) {
  return [
    ...store.listMembers(db, id).map((m) => ({ kind: 'login', email: m.email, access: m.access, role: m.role })),
    ...store.listGuests(db, id).map((g) => ({ kind: 'guest', email: g.email, access: g.access, last_opened_at: g.last_used_at })),
  ];
}

function listBusinesses(ctx) {
  const { db, actor } = ctx;
  if (isGuest(actor)) {
    const sessions = store.listSessionsByIds(db, store.guestSessionIds(db, guestEmail(actor)));
    const ids = [...new Set(sessions.map((s) => s.business_id).filter(Boolean))];
    const rows = ids.length ? db.prepare(`SELECT id, external_ref, name, status FROM business WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`).all(...ids) : [];
    return ok({ data: rows.map((b) => { const ss = sessions.filter((s) => s.business_id === b.id); return { ...b, sessions: ss.length, running: ss.reduce((n, s) => n + s.running, 0), pending: 0 }; }) });
  }
  const rows = db.prepare("SELECT id, external_ref, name, status FROM business WHERE deleted_at IS NULL AND status <> 'archived' ORDER BY name").all().filter((b) => canSeeBusiness(actor, b.id));
  const mine = store.listSessions(db, { businessId: null, userId: actor.userId, isOperator: actor.role === 'operator' });
  return ok({
    data: rows.map((b) => {
      const ss = mine.filter((s) => s.business_id === b.id);
      return { ...b, sessions: ss.length, running: ss.reduce((n, s) => n + s.running, 0), pending: ss.reduce((n, s) => n + s.pending, 0) };
    }),
  });
}

function listSessions(ctx, query) {
  const { db, actor } = ctx;
  if (isGuest(actor)) {
    const all = store.listSessionsByIds(db, store.guestSessionIds(db, guestEmail(actor)));
    return ok({ data: query.business_id ? all.filter((s) => s.business_id === query.business_id) : all });
  }
  if (query.business_id && !canSeeBusiness(actor, query.business_id)) return err(404, 'not_found', 'No such business.');
  const data = store.listSessions(db, { businessId: query.business_id || null, userId: actor.userId, isOperator: actor.role === 'operator' });
  return ok({ data: query.business_id || actor.role === 'operator' ? data : data.filter((s) => s.business_id === actor.businessId) });
}

function createSession(ctx, body) {
  if (isGuest(ctx.actor)) return err(403, 'forbidden', 'A guest can use the conversation they were invited to, but cannot start new ones.');
  const businessId = body.business_id || null;
  if (businessId ? !canSeeBusiness(ctx.actor, businessId) : ctx.actor.role !== 'operator') return err(404, 'not_found', 'No such business.');
  const title = String(body.title || '').trim().slice(0, 120) || (businessId ? 'New conversation' : 'New business');
  return ok(store.createSession(ctx.db, { businessId, title, userId: ctx.actor.userId }), 201);
}

function getSession(ctx, id) {
  const o = open(ctx.db, ctx.actor, id);
  if (!o) return err(404, 'not_found', 'No such conversation.');
  const full = can(o.access, 'full');
  return ok({
    session: o.s,
    access: o.access, // what THIS person may do here: the screen shows or hides its buttons from it
    messages: (() => { const files = store.attachmentMeta(ctx.db, id); return store.listMessages(ctx.db, id).map((m) => ({ ...m, attachments: files[m.id] || [] })); })(),
    runs: store.listRuns(ctx.db, id),
    proposals: store.listProposals(ctx.db, id),
    artifacts: store.listArtifacts(ctx.db, id),
    // who else is in here, and the email log, are for people who manage the conversation only
    members: full ? membersView(ctx.db, id) : [],
    invite_emails: full ? store.listInviteEmails(ctx.db, id) : [],
  });
}

function postMessage(ctx, id, body) {
  const o = open(ctx.db, ctx.actor, id);
  if (!o) return err(404, 'not_found', 'No such conversation.');
  if (!can(o.access, 'ask')) return err(403, 'forbidden', 'You can read this conversation, but you were not given access to ask in it.');
  const parsed = attachmentsLib.parse(body.attachments);
  if (parsed.error) return err(422, 'validation_error', parsed.error);
  const text = String(body.text || '').trim() || (parsed.files.length ? `(attached ${parsed.files.map((f) => f.name).join(', ')})` : '');
  if (!text) return err(422, 'validation_error', 'Write a message first.');
  if (text.length > MAX_MESSAGE_CHARS) return err(422, 'validation_error', `Please keep a message under ${MAX_MESSAGE_CHARS} characters.`);
  if (ctx.db.prepare("SELECT 1 FROM workspace_run WHERE session_id = ? AND status = 'running'").get(id)) {
    return err(409, 'busy', 'The agent is still working on your last message.');
  }
  const messageId = store.addMessage(ctx.db, { sessionId: id, role: 'user', userId: ctx.actor.userId, text });
  if (parsed.files.length) store.addAttachments(ctx.db, { sessionId: id, messageId, files: parsed.files, userId: ctx.actor.userId });
  const runId = store.startRun(ctx.db, { sessionId: id, userId: ctx.actor.userId });
  // Work happens in the background; the screen polls the conversation to follow along.
  ctx.deps.schedule(() => runAgent({ db: ctx.db, deps: ctx.deps, session: o.s, runId, actor: ctx.actor, access: o.access }));
  return ok({ run_id: runId }, 202);
}

function decide(ctx, proposalId, approve) {
  const p = store.getProposal(ctx.db, proposalId);
  const o = p && open(ctx.db, ctx.actor, p.session_id);
  if (!p || !o) return err(404, 'not_found', 'No such proposal.');
  if (!can(o.access, 'full') || isGuest(ctx.actor)) return err(403, 'forbidden', 'Only someone with full access can approve or reject a change.');
  const s = o.s;
  if (p.status !== 'pending') return err(409, 'already_decided', `This was already ${p.status}.`);
  const actor = ctx.actor;
  // A proposal may only touch the business its conversation belongs to (or create one from a no-business conversation).
  const inBounds = p.action === 'create_business' ? !s.business_id : p.args.business_id === s.business_id;
  if (!inBounds) return err(409, 'out_of_bounds', 'This change is outside the business of this conversation, so it cannot be applied here.');
  if (!approve) {
    store.decideProposal(ctx.db, p.id, { status: 'rejected', userId: actor.userId });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Okay, I did not do that: ${p.summary}` });
    return ok({ status: 'rejected' });
  }
  if (p.action === 'start_login_day') {
    // Real phone calls: only an operator may start them, and it goes through the same validation as the Login Day screen.
    if (actor.role !== 'operator') return err(403, 'forbidden', 'Only an operator can approve phone calls.');
    const lr = loginDay.create({ db: ctx.db, actor }, { businessId: p.args.business_id, circle: p.args.circle, loginDate: p.args.login_date, callDate: loginDayStore.istToday(), schemeText: p.args.scheme_text });
    if (lr.status === 201) {
      store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: lr.body.id });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done — the list for ${p.args.circle} is ready (${lr.body.callable} CSPs). ${lr.body.starts || ''} You can follow each call on the Login Day screen.`.trim() });
      return ok({ status: 'applied', login_day_id: lr.body.id, starts: lr.body.starts });
    }
    const why = lr.body?.error?.message || 'It was not allowed.';
    store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: why });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `The calls were not started: ${why}` });
    return ok({ status: 'failed', reason: why });
  }
  if (p.action === 'start_campaign' || p.action === 'cancel_campaign') {
    // Real calls and messages: only an operator may start or stop a campaign, through the same checks as the Campaigns screen.
    if (actor.role !== 'operator') return err(403, 'forbidden', 'Only an operator can approve a campaign.');
    const camp = require('../org/campaign');
    let made; let note;
    if (p.action === 'start_campaign') {
      made = camp.create(ctx.db, { businessId: p.args.business_id, body: { circle: p.args.circle, startDate: p.args.start_date, days: p.args.days, targets: p.args.targets, channels: p.args.channels, name: p.args.name }, actor: actor.userId });
      if (!made.error) {
        const on = camp.activate(ctx.db, { id: made.campaign.id, actor: actor.userId });
        if (on.error) made = { error: on.error };
        else note = `Started "${on.campaign.name}": ${on.ai_call_days.length} AI call day${on.ai_call_days.length === 1 ? '' : 's'} scheduled${on.ai_call_days_skipped.length ? ` (skipped: ${on.ai_call_days_skipped.map((x) => `${x.date}: ${x.reason}`).join('; ')})` : ''}${on.fed_to_circle_agent && on.fed_to_circle_agent.fed ? `, and given to the ${on.fed_to_circle_agent.node} agent` : ''}. Follow it under Calls → Campaigns, and in the Hierarchy.`;
      }
    } else {
      const c = camp.cancel(ctx.db, { id: p.args.id });
      made = c.error ? { error: c.error } : {};
      note = `Cancelled the campaign. Calls already handed to the voice platform cannot be recalled.`;
    }
    if (made.error) {
      store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: made.error });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `That could not be done: ${made.error}` });
      return ok({ status: 'failed', reason: made.error });
    }
    activity.record(ctx.db, actor, { businessId: p.args.business_id, action: p.action === 'start_campaign' ? 'campaign.start' : 'campaign.cancel', summary: p.summary.slice(0, 280) });
    store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: (made.campaign && made.campaign.id) || p.args.id });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done. ${note}` });
    return ok({ status: 'applied' });
  }
  if (p.action === 'run_fix') {
    if (actor.role !== 'operator') return err(403, 'forbidden', 'Only an operator can approve a repair.');
    return require('./fixes').apply(ctx.db, { fix: p.args.fix, args: p.args, businessId: p.args.business_id, actor: actor.userId }).then((r) => {
      if (r.error) {
        store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: r.error });
        store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `That could not be done: ${r.error}` });
        return ok({ status: 'failed', reason: r.error });
      }
      activity.record(ctx.db, actor, { businessId: p.args.business_id, action: `fix.${p.args.fix}`, summary: p.summary.slice(0, 280) });
      store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: r.words.slice(0, 200) });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done. ${r.words}` });
      return ok({ status: 'applied' });
    });
  }
  if (p.action === 'give_instruction') {
    const r0 = require('../org/instructions').give(ctx.db, { businessId: p.args.business_id, nodeId: p.args.node_id, cspCode: p.args.csp_code, kind: p.args.kind, text: p.args.text, product: p.args.product, until: p.args.until, actor: actor.userId });
    if (r0.error) {
      store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: r0.error });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `That could not be given: ${r0.error}` });
      return ok({ status: 'failed', reason: r0.error });
    }
    require('../org/instructions').applyNow(ctx.db, { id: r0.id, businessId: p.args.business_id, nodeId: p.args.node_id, cspCode: p.args.csp_code, kind: p.args.kind, actor: actor.userId });
    activity.record(ctx.db, actor, { businessId: p.args.business_id, action: 'instruction.give', summary: p.summary.slice(0, 280) });
    store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: r0.id });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done: it is held by that agent now and passed down to every agent below it (${r0.reaches} CSP${r0.reaches === 1 ? '' : 's'}), and it overrides their current plan${p.args.kind === 'hold' ? ': messages already planned for them are being held now' : p.args.kind === 'focus' ? ': their plans are being redone around it now' : ' only as background, because it names nothing to do (use hold or focus to make agents act)'}. You can see it in the Hierarchy.` });
    return ok({ status: 'applied', context_id: r0.id });
  }
  if (p.action === 'schedule_rule') {
    const job = ctx.db.prepare('SELECT id FROM job WHERE id = ? AND business_id = ? AND deleted_at IS NULL').get(p.args.job_id, p.args.business_id);
    if (!job) {
      store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: 'rule not found' });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: 'That rule no longer exists, so nothing was changed.' });
      return ok({ status: 'failed', reason: 'rule not found' });
    }
    jobsRepo.update(ctx.db, p.args.job_id, { cadence: p.args.cadence, time_of_day: p.args.time_of_day, enabled: p.args.enabled }, actor.userId);
    activity.record(ctx.db, actor, { businessId: p.args.business_id, action: 'rule.scheduled', summary: `${p.args.cadence === 'daily' ? 'Put' : 'Took'} the rule “${p.args.rule_name}” ${p.args.cadence === 'daily' ? 'on a daily time' : 'off the clock'}, from the Workspace` });
    store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: p.args.job_id });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done: ${p.summary} You can see it on the Schedule page.` });
    return ok({ status: 'applied' });
  }
  if (p.action === 'do_not_contact') {
    try {
      const r0 = consentStore.set(ctx.db, { businessId: p.args.business_id, channel: p.args.channel, contact: p.args.contact, status: p.args.status, reason: p.args.reason, source: 'workspace', by: actor.userId });
      activity.record(ctx.db, actor, { businessId: p.args.business_id, action: `consent.${r0.status}`, summary: `${r0.status === 'opted_out' ? 'Added' : 'Removed'} ${activity.mask(r0.contact)} ${r0.status === 'opted_out' ? 'to' : 'from'} the do-not-contact list (${r0.channel}), from the Workspace` });
      store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: r0.contact });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: r0.status === 'opted_out' ? `Done: ${activity.mask(r0.contact)} is on the do-not-contact list. You can see the list under Messages → Do not contact.` : `Done: ${activity.mask(r0.contact)} can be contacted again.` });
      return ok({ status: 'applied' });
    } catch (e) {
      store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: e.message });
      store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `That could not be saved: ${e.message}` });
      return ok({ status: 'failed', reason: e.message });
    }
  }
  const bctx = { db: ctx.db, auth: actor };
  const r = p.action === 'create_business' ? businessesController.create(bctx, p.args) : businessesController.patch(bctx, p.args.business_id, p.args.changes);
  if (r.status >= 200 && r.status < 300) {
    store.decideProposal(ctx.db, p.id, { status: 'applied', userId: actor.userId, result: r.body.id });
    store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `Done: ${p.summary}` });
    return ok({ status: 'applied', business_id: r.body.id });
  }
  const reason = r.body?.error?.message || 'It was not allowed.';
  store.decideProposal(ctx.db, p.id, { status: 'failed', userId: actor.userId, result: reason });
  store.addMessage(ctx.db, { sessionId: s.id, role: 'assistant', text: `That change could not be made: ${reason}` });
  return ok({ status: 'failed', reason });
}

// records a Workspace action against the business its conversation belongs to
function logWorkspace(ctx, sessionId, action, summary) {
  const s = ctx.db.prepare('SELECT business_id FROM workspace_session WHERE id = ?').get(sessionId);
  activity.record(ctx.db, ctx.actor, { businessId: (s && s.business_id) || null, action, summary });
}

const nameFromEmail = (email) => String(email).split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Queues the invite email. TARA never sends it itself: the separate email sender on the rack (like the WhatsApp one) picks it
// up within a few minutes, sends it through the EKO email platform, and reports back. The key lives only with that sender.
// A guest's email carries their sign-in link (the secret is only ever in this email); a person with a login gets the plain page link.
function queueInviteEmail(ctx, session, invitee, { guestToken = null, access }) {
  const inviter = usersRepo.findById(ctx.db, ctx.actor.userId);
  const business = session.business_id ? ctx.db.prepare('SELECT name FROM business WHERE id = ?').get(session.business_id) : null;
  const link = guestToken ? `${ctx.baseUrl}${BASE_PATH}/join?token=${guestToken}` : `${ctx.baseUrl}/workspace`;
  const mail = buildInviteEmail({
    inviterEmail: (inviter && inviter.email) || (isGuest(ctx.actor) ? guestEmail(ctx.actor) : null),
    businessName: business && business.name,
    title: session.title,
    link,
    guest: Boolean(guestToken),
    access,
  });
  store.enqueueInviteEmail(ctx.db, { sessionId: session.id, toEmail: invitee.email, name: nameFromEmail(invitee.email), subject: mail.subject, message: mail.body, ctaUrl: mail.ctaUrl, ctaText: mail.ctaText, createdBy: ctx.actor.userId });
  return { status: 'queued', message: `Invited. An email to ${invitee.email} is queued and goes out within a few minutes.` };
}

function guestDomainAllowed(email) {
  const list = String(process.env.WORKSPACE_GUEST_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return list.length === 0 || list.includes(String(email).split('@')[1].toLowerCase());
}

function invite(ctx, id, body) {
  const o = open(ctx.db, ctx.actor, id);
  if (!o) return err(404, 'not_found', 'No such conversation.');
  if (!can(o.access, 'full') || isGuest(ctx.actor)) return err(403, 'forbidden', 'Only someone with full access can invite people.');
  const s = o.s;
  const email = String(body.email || '').trim();
  if (!EMAIL_RE.test(email)) return err(422, 'validation_error', 'Please type a valid email address.');
  const level = body.access === undefined || body.access === '' ? null : String(body.access);
  if (level !== null && !ACCESS_LEVELS.includes(level)) return err(422, 'validation_error', `Access must be one of: ${ACCESS_LEVELS.join(', ')}.`);

  const u = usersRepo.findByEmail(ctx.db, email);
  const hasLoginHere = u && u.status === 'active' && (u.role === 'operator' || (u.role === 'business_admin' && u.business_id === s.business_id));
  const lastMailTo = () => store.listInviteEmails(ctx.db, id).filter((m) => m.to_email.toLowerCase() === email.toLowerCase()).pop();
  const peopleCount = () => store.listMembers(ctx.db, id).length + store.listGuests(ctx.db, id).length;

  // ---- someone with a TARA login: becomes a member, with the chosen level (operators always have full access anyway)
  if (hasLoginHere) {
    const lvl = level || 'full';
    if (s.created_by === u.id) return ok({ members: membersView(ctx.db, id), email: 'already', message: 'They started this conversation, so they already have full access.' });
    const isMember = store.isMember(ctx.db, id, u.id);
    if (!isMember && peopleCount() >= MAX_MEMBERS) return err(409, 'too_many', `At most ${MAX_MEMBERS} people can be invited to one conversation.`);
    if (!isMember) {
      store.addMember(ctx.db, id, u.id, ctx.actor.userId, lvl);
      const mail = queueInviteEmail(ctx, s, u, { access: lvl });
      return ok({ members: membersView(ctx.db, id), email: mail.status, message: mail.message });
    }
    const last = lastMailTo();
    if (last && last.status === 'failed') {
      store.setMemberAccess(ctx.db, id, u.id, lvl);
      const mail = queueInviteEmail(ctx, s, u, { access: lvl });
      return ok({ members: membersView(ctx.db, id), email: mail.status, message: mail.message });
    }
    const changed = store.memberAccess(ctx.db, id, u.id) !== lvl;
    if (changed) store.setMemberAccess(ctx.db, id, u.id, lvl);
    return ok({ members: membersView(ctx.db, id), email: changed ? 'updated' : 'already', message: changed ? `Their access is now: ${lvl}.` : 'They already have this access.' });
  }

  // ---- no login for this business: they come in as a guest through an emailed link (no id or password to create)
  if (!s.business_id) return err(409, 'needs_business', 'A guest can only be invited to a conversation about an existing business.');
  const lvl = level || 'ask';
  if (!GUEST_LEVELS.includes(lvl)) return err(422, 'needs_login', 'Full access needs a TARA login. Choose view, ask or suggest — or create their login under Settings → Team first.');
  if (!guestDomainAllowed(email)) return err(403, 'domain_not_allowed', 'Guests can only be invited with an email address from an allowed company domain.');
  const current = store.guestAccess(ctx.db, email, id);
  if (current) {
    const last = lastMailTo();
    if (last && last.status === 'failed') {
      const g = store.createGuestInvite(ctx.db, { sessionId: id, businessId: s.business_id, email, createdBy: ctx.actor.userId, access: lvl });
      const mail = queueInviteEmail(ctx, s, { email }, { guestToken: g.token, access: lvl });
      return ok({ members: membersView(ctx.db, id), email: mail.status, guest: true, message: mail.message });
    }
    const changed = current !== lvl;
    if (changed) store.setGuestAccess(ctx.db, id, email, lvl);
    return ok({ members: membersView(ctx.db, id), email: changed ? 'updated' : 'already', guest: true, message: changed ? `Their access is now: ${lvl}.` : 'They already have this access.' });
  }
  if (peopleCount() >= MAX_MEMBERS) return err(409, 'too_many', `At most ${MAX_MEMBERS} people can be invited to one conversation.`);
  const g = store.createGuestInvite(ctx.db, { sessionId: id, businessId: s.business_id, email, createdBy: ctx.actor.userId, access: lvl });
  const mail = queueInviteEmail(ctx, s, { email }, { guestToken: g.token, access: lvl });
  return ok({ members: membersView(ctx.db, id), email: mail.status, guest: true, message: `Invited. ${email} gets an email with a link that opens this conversation — no login needed.` });
}

// Takes someone out of the conversation at once. A guest's link and any open browser stop working immediately.
function removePerson(ctx, id, body) {
  const o = open(ctx.db, ctx.actor, id);
  if (!o) return err(404, 'not_found', 'No such conversation.');
  if (!can(o.access, 'full') || isGuest(ctx.actor)) return err(403, 'forbidden', 'Only someone with full access can remove people.');
  const email = String(body.email || '').trim().toLowerCase();
  const u = usersRepo.findByEmail(ctx.db, email);
  let removed = store.revokeGuest(ctx.db, id, email);
  if (u && u.id !== o.s.created_by) removed += store.removeMember(ctx.db, id, u.id);
  if (!removed) return err(404, 'not_found', 'That person is not in this conversation (the person who started it cannot be removed).');
  return ok({ members: membersView(ctx.db, id), message: `${email} was removed.` });
}

function getArtifact(ctx, id) {
  const a = store.getArtifact(ctx.db, id);
  const o = a && open(ctx.db, ctx.actor, a.session_id);
  if (!a || !o) return err(404, 'not_found', 'No such document.');
  return ok(a);
}

// The rack email sender's two calls. It signs in as an operator (same as the WhatsApp sender).
function mailPending(ctx, query) {
  if (ctx.actor.role !== 'operator') return err(403, 'forbidden', 'Only the operator sender can fetch queued emails.');
  const rows = store.claimPendingInviteEmails(ctx.db, { peek: query.peek === '1' || query.peek === 'true' });
  return ok({ data: rows });
}

function mailReport(ctx, body) {
  if (ctx.actor.role !== 'operator') return err(403, 'forbidden', 'Only the operator sender can report emails.');
  if (!body.id || !['sent', 'failed', 'pending'].includes(body.status)) return err(422, 'validation_error', 'id and status (sent / failed / pending) are required.');
  return store.reportInviteEmail(ctx.db, String(body.id), { status: body.status, detail: body.detail }) ? ok({ ok: true }) : err(404, 'not_found', 'No such queued email.');
}

// May return a promise.
function route(ctx, method, rest, query, body) {
  const seg = rest.split('/').filter(Boolean);
  if (seg[0] === 'mail' && seg.length === 2 && seg[1] === 'pending' && method === 'GET') return mailPending(ctx, query);
  if (seg[0] === 'mail' && seg.length === 2 && seg[1] === 'report' && method === 'POST') return mailReport(ctx, body);
  if (method === 'GET' && seg.length === 1 && seg[0] === 'businesses') return listBusinesses(ctx);
  if (method === 'GET' && seg.length === 3 && seg[0] === 'businesses' && seg[2] === 'activity') {
    // the plan and what was done (messages, RM calls, AI calls) for one business: for people with a login to it, never a guest
    if (isGuest(ctx.actor) || !canSeeBusiness(ctx.actor, seg[1])) return err(403, 'forbidden', 'You cannot open this business.');
    const r = require('./activity').activity(ctx.db, { businessId: seg[1], kind: query.kind || 'plan', days: query.days, day: query.day || null });
    return r.error ? err(400, 'bad_request', r.error) : ok(r);
  }
  if (seg[0] === 'sessions') {
    if (seg.length === 1 && method === 'GET') return listSessions(ctx, query);
    if (seg.length === 1 && method === 'POST') return createSession(ctx, body);
    if (seg.length === 2 && method === 'GET') return getSession(ctx, seg[1]);
    if (seg.length === 3 && seg[2] === 'messages' && method === 'POST') return postMessage(ctx, seg[1], body);
    if (seg.length === 3 && seg[2] === 'members' && method === 'POST') {
      const r = invite(ctx, seg[1], body);
      if (r.status < 300 && r.body.email !== 'already') logWorkspace(ctx, seg[1], 'workspace.invite', `Invited ${activity.mask(body.email)}${body.access ? ` (${body.access} access)` : ''}`);
      return r;
    }
    if (seg.length === 4 && seg[2] === 'members' && seg[3] === 'remove' && method === 'POST') {
      const r = removePerson(ctx, seg[1], body);
      if (r.status < 300) logWorkspace(ctx, seg[1], 'workspace.remove', `Removed ${activity.mask(body.email)} from a conversation`);
      return r;
    }
  }
  if (seg[0] === 'proposals' && seg.length === 3 && method === 'POST' && (seg[2] === 'approve' || seg[2] === 'reject')) {
    const proposal = store.getProposal(ctx.db, seg[1]);
    const finish = (r) => {
      if (proposal && r.status < 300) {
        const outcome = r.body.status; // rejected | applied | failed
        logWorkspace(ctx, proposal.session_id, `proposal.${outcome}`, `${outcome === 'rejected' ? 'Rejected' : outcome === 'applied' ? 'Approved' : 'Approved (but it failed)'}: ${proposal.summary}`);
      }
      return r;
    };
    const r = decide(ctx, seg[1], seg[2] === 'approve');
    return r && typeof r.then === 'function' ? r.then(finish) : finish(r); // a repair may take a moment (planning again), so it answers later
  }
  if (seg[0] === 'artifacts' && seg.length === 2 && method === 'GET') return getArtifact(ctx, seg[1]);
  return err(404, 'not_found', 'No such Workspace route.');
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('That message is too large. Attach fewer or smaller files.'), { statusCode: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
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

// The address people use to open TARA, for links in emails. TARA is served under a sub-path (https://indev.eko.in/orchestrator/),
// so the host alone is not enough: the prefix is taken from the page the person is on (the Referer), but only when it is on the
// same host as the request. APP_BASE_URL, when set, wins.
function baseUrlFor(req) {
  if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL.replace(/\/$/, '');
  const h = req.headers || {};
  const proto = String(h['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  if (!host) return '';
  const origin = `${proto}://${host}`;
  try {
    const ref = new URL(String(h.referer || ''));
    const at = ref.pathname.indexOf('/workspace');
    if (ref.host === host && at >= 0) return origin + ref.pathname.slice(0, at).replace(/\/$/, '');
  } catch {
    /* no usable referer: fall back to the bare host */
  }
  return origin;
}

const JOIN_FAILED_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TARA</title>
<body style="font-family:Arial,sans-serif;background:#eef3f9;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center">
<div style="max-width:440px;background:#fff;border-radius:16px;padding:32px;border:1px solid #dce5ee;text-align:center">
<div style="font:900 22px Arial;letter-spacing:.2em;color:#0a84c6">TARA</div>
<h2 style="margin:16px 0 8px">Ye link ab kaam nahi karta</h2>
<p style="color:#3e5064;line-height:1.5">Link purana ho gaya hai ya hata diya gaya hai. Jisne aapko bulaya tha unse naya invite bhejne ko kahein.</p></div></body>`;

// The public sign-in link from an invite email (no session yet): a valid secret signs the guest in and opens their conversation.
// The relative redirect keeps working when TARA is served under a sub-path (https://indev.eko.in/orchestrator/...).
function handleJoin(db, req, res, url) {
  const inv = store.useGuestToken(db, url.searchParams.get('token'));
  if (!inv) {
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end(JOIN_FAILED_PAGE);
    return;
  }
  const { cookie } = authModule.createSession({ role: 'workspace_guest', businessId: inv.business_id, userId: `guest:${inv.email}` });
  res.writeHead(302, { 'Set-Cookie': cookie, Location: `../../../workspace?s=${encodeURIComponent(inv.session_id)}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end();
}

// deps: { config, secrets, llm? (tests), schedule? (tests) }
function createHandler(db, deps = {}) {
  const full = {
    config: deps.config || require('../agent/config').config,
    secrets: deps.secrets || null,
    settings: deps.settings || null,
    spawn: deps.spawn,
    llm: deps.llm,
    schedule: deps.schedule || ((fn) => setImmediate(() => { fn(); })),
  };
  // A run that was in flight when the server stopped can never finish; mark it so the screen is honest.
  try {
    store.failStaleRuns(db);
  } catch {
    /* table not migrated yet in some test setups */
  }
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`)) return false;
    const send = (r) => {
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(r.body));
    };
    if (req.method === 'GET' && url.pathname === `${BASE_PATH}/join`) {
      handleJoin(db, req, res, url);
      return true;
    }
    const denied = gate(req.auth);
    if (denied) return send(denied), true;
    const dl = req.method === 'GET' ? /^\/sessions\/([^/]+)\/attachments\/([^/]+)$/.exec(url.pathname.slice(BASE_PATH.length)) : null;
    if (dl) {
      const o = open(db, req.auth, dl[1]);
      const a = o && store.getAttachment(db, dl[2]);
      if (!o || !a || a.session_id !== dl[1]) return send(err(404, 'not_found', 'No such file.')), true;
      const safe = a.name.replace(/[^\w.\- ]/g, '_');
      res.writeHead(200, { 'Content-Type': a.mime, 'Content-Length': a.size, 'Content-Disposition': `${attachmentsLib.kindOf(a.mime) === 'image' || a.mime === 'application/pdf' ? 'inline' : 'attachment'}; filename="${safe}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' });
      res.end(Buffer.from(a.data));
      return true;
    }
    try {
      const body = req.method === 'POST' ? await readJson(req) : {};
      const query = Object.fromEntries(url.searchParams);
      const baseUrl = baseUrlFor(req);
      send(await route({ db, actor: req.auth, deps: full, baseUrl }, req.method, url.pathname.slice(BASE_PATH.length), query, body));
    } catch (e) {
      send(err(e.statusCode || 500, 'internal_error', e.message));
    }
    return true;
  };
}

module.exports = { createHandler, route, gate, baseUrlFor, handleJoin, BASE_PATH, ACCESS_LEVELS };
