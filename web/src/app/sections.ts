/**
 * THE MAP OF THE APP. One list, in one place: every page has exactly one home section, and the left bar, the tab strip at the top of
 * each page and the "Find a page" box all read from here — so they can never disagree.
 *
 * Sections are named after the question a person is asking:
 *   Dashboard  how are we doing? (full dashboard, the Today cards from its View menu, with usage and cost at the bottom)
 *   Messages   what was sent, and when does it go?
 *   Calls      who should be called?
 *   Partners   who are my partners and how are they doing?
 *   Agents     what are the automatic helpers doing, and are they healthy?
 *   Workspace  ask or change something
 *   Settings   set things up
 *
 * Every route that existed before still exists, so no link or bookmark breaks.
 */

export type Who = 'all' | 'staff' | 'operator';

export interface TabDef { to: string; label: string; testid: string; who: Who; /** other paths that count as this tab being open */ also?: string[] }

export interface SectionDef {
  key: 'today' | 'messages' | 'calls' | 'partners' | 'agents' | 'harness' | 'workspace' | 'settings';
  title: string;
  /** the one-line answer shown under the section name in the Find box */
  question: string;
  testid: string;
  tabs: TabDef[];
  /** every path that belongs to this section (so its icon stays lit and its tab strip shows) */
  paths: string[];
  /** where the left-bar icon goes */
  entry: { staff: string; other: string };
  who: Who;
}

export const SECTIONS: SectionDef[] = [
  {
    key: 'today', title: 'Dashboard', question: 'How are we doing?', testid: 'nav-today', who: 'all',
    entry: { staff: '/dashboard', other: '/dashboard' },
    tabs: [
      { to: '/dashboard', label: 'Dashboard', testid: 'subnav-dashboard', who: 'all' },
    ],
    paths: ['/today', '/dashboard'],
  },
  {
    key: 'messages', title: 'Messages', question: 'What was sent, and when does it go?', testid: 'nav-messages', who: 'all',
    entry: { staff: '/messages', other: '/messages' },
    tabs: [
      { to: '/messages', label: 'Sent', testid: 'subnav-messages', who: 'all' },
      { to: '/schedule', label: 'Schedule', testid: 'subnav-schedule', who: 'staff' },
      { to: '/message-connectors', label: 'Connectors', testid: 'subnav-message-connectors', who: 'staff' },
    ],
    paths: ['/messages', '/schedule', '/message-connectors'],
  },
  {
    key: 'calls', title: 'Calls', question: 'Who should be called?', testid: 'nav-calls', who: 'staff',
    entry: { staff: '/rm-plan', other: '/rm-plan' },
    tabs: [
      { to: '/rm-plan', label: 'RM calls today', testid: 'subnav-rm-plan', who: 'staff' },
      { to: '/login-day', label: 'Login Day (AI calls)', testid: 'subnav-login-day', who: 'operator' },
      { to: '/campaigns', label: 'Campaigns', testid: 'subnav-campaigns', who: 'staff' },
      { to: '/call-connectors', label: 'Connectors', testid: 'subnav-call-connectors', who: 'staff' },
    ],
    paths: ['/rm-plan', '/login-day', '/campaigns', '/call-connectors'],
  },
  {
    key: 'partners', title: 'Partners', question: 'Who are my partners and how are they doing?', testid: 'nav-entities', who: 'all',
    entry: { staff: '/entities', other: '/entities' },
    tabs: [
      { to: '/entities', label: 'Partners and goals', testid: 'subnav-entities', who: 'all' },
    ],
    paths: ['/entities', '/hierarchy', '/feed-agent', '/growth', '/csp-journey', '/sara-digest', '/sheet-syncs'],
  },
  {
    key: 'agents', title: 'Agents', question: 'What are the helpers doing, and are they healthy?', testid: 'nav-agent-activity', who: 'all',
    entry: { staff: '/agents', other: '/agent-pipeline' },
    tabs: [
      { to: '/agents', label: 'Agents', testid: 'subnav-agents', who: 'staff' },
      { to: '/agent-pipeline', label: 'Live', testid: 'subnav-agent-pipeline', who: 'all' },
      { to: '/plans', label: 'Plans to review', testid: 'subnav-plans', who: 'all', also: ['/plans/'] },
      { to: '/insights', label: 'Learning', testid: 'subnav-insights', who: 'staff', also: ['/impact'] },
      { to: '/watchdog', label: 'Health and rules', testid: 'subnav-watchdog', who: 'all', also: ['/jobs', '/activity'] },
    ],
    paths: ['/agents', '/agent-pipeline', '/agent-map', '/impact', '/insights', '/plans', '/jobs', '/watchdog', '/activity'],
  },
  {
    key: 'harness', title: 'Harness', question: 'What is TARA built from, and what is it doing now?', testid: 'nav-harness', who: 'staff',
    entry: { staff: '/harness', other: '/harness' },
    tabs: [
      { to: '/harness', label: 'Whole system', testid: 'subnav-harness', who: 'staff' },
      { to: '/telemetry', label: 'Telemetry', testid: 'subnav-telemetry', who: 'staff' },
      { to: '/calls-harness', label: 'Calls', testid: 'subnav-calls-harness', who: 'staff' },
    ],
    paths: ['/harness', '/telemetry', '/calls-harness'],
  },
  {
    key: 'workspace', title: 'Workspace', question: 'Ask something or change something', testid: 'nav-workspace', who: 'staff',
    entry: { staff: '/workspace', other: '/workspace' }, tabs: [], paths: ['/workspace'],
  },
  {
    key: 'settings', title: 'Settings', question: 'Set things up', testid: 'nav-settings', who: 'staff',
    entry: { staff: '/settings', other: '/settings' }, tabs: [], paths: ['/settings', '/onboarding'],
  },
];

export const isStaffRole = (role: string | undefined): boolean => role === 'operator' || role === 'business_admin';

export const allowed = (who: Who, role: string | undefined): boolean => who === 'all' || (who === 'staff' && isStaffRole(role)) || (who === 'operator' && role === 'operator');

const under = (pathname: string, p: string): boolean => pathname === p || pathname.startsWith(`${p}/`);

/** the section a page belongs to, or null (for example the sign-in page) */
export function sectionFor(pathname: string): SectionDef | null {
  return SECTIONS.find((s) => s.paths.some((p) => under(pathname, p))) ?? null;
}

export const visibleSections = (role: string | undefined): SectionDef[] => SECTIONS.filter((s) => allowed(s.who, role));
export const visibleTabs = (section: SectionDef, role: string | undefined): TabDef[] => section.tabs.filter((t) => allowed(t.who, role));

// ---------------------------------------------------------------------------------------------- the "Find a page" index
export interface FindEntry { title: string; section: string; to: string; words: string; who: Who }

/** Plain-language entries. `words` are the other ways someone might ask for the same page. */
export const FIND_INDEX: FindEntry[] = [
  { title: 'Today: day and month at a glance', section: 'Dashboard', to: '/dashboard?view=today', who: 'staff', words: 'home start overview month goal how are we doing what to do first' },
  { title: 'Full dashboard', section: 'Dashboard', to: '/dashboard', who: 'all', words: 'home charts numbers trends kpi' },
  { title: 'Messages sent', section: 'Messages', to: '/messages', who: 'all', words: 'email whatsapp sent history what was sent log' },
  { title: 'Messages sent today', section: 'Messages', to: '/messages?date=today', who: 'all', words: 'today sent email whatsapp count' },
  { title: 'Schedule — when things happen', section: 'Messages', to: '/schedule', who: 'staff', words: 'time timing when kab sync whatsapp email calls backup cron timetable' },
  { title: 'Usage and cost (on the Dashboard)', section: 'Dashboard', to: '/dashboard', who: 'staff', words: 'usage how many messages calls cost limit bill monthly spend' },
  { title: 'Message connectors (WhatsApp, email)', section: 'Messages', to: '/message-connectors', who: 'staff', words: 'connector connectors whatsapp email sender gmail integration api working health status' },
  { title: 'Calling connectors (AI calling)', section: 'Calls', to: '/call-connectors', who: 'staff', words: 'connector connectors voxbot ai calling voice integration api working health status' },
  { title: 'RM calls today', section: 'Calls', to: '/rm-plan', who: 'staff', words: 'rm call list who to call plan daily revenue target opportunities' },
  { title: 'Campaigns: a push on schemes for a circle over a few days, by AI calls and messages', section: 'Calls', to: '/campaigns', who: 'staff', words: 'campaign four days delhi apy pmjjby pmsby target per day ai calls messages progress track push circle' },
  { title: 'Login Day AI calls', section: 'Calls', to: '/login-day', who: 'operator', words: 'login day voice ai voxbot circle phone calls' },
  { title: 'Telemetry: is it running, what did it do, did it work, is it right', section: 'Harness', to: '/telemetry', who: 'staff', words: 'telemetry live jobs running health sends failed outcome alerts watchdog what is happening now' },
  { title: 'Calls: harness and telemetry', section: 'Harness', to: '/calls-harness', who: 'staff', words: 'harness telemetry calls rm login day voice what is built saved stores gaps' },
  { title: 'Partners and goals', section: 'Partners', to: '/entities', who: 'all', words: 'csp partners businesses goals products achievements entities list' },
  { title: 'Hierarchy: feed an agent first, then every part, growth and journeys', section: 'Partners', to: '/hierarchy', who: 'all', words: 'hierarchy lho rbo branch ao rm dc circle tree agents under feed chat message calendar holidays sbi scorecard' },
  { title: 'Hierarchy map: every part and its agent', section: 'Partners', to: '/hierarchy?tab=map', who: 'all', words: 'hierarchy map tree circle rbo branch ao rm dc agent csps under sbi scorecard calendar' },
  { title: 'Growing or slipping partners', section: 'Partners', to: '/hierarchy?tab=growth', who: 'all', words: 'growth degrow score slipping grow' },
  { title: 'One partner\'s journey', section: 'Partners', to: '/hierarchy?tab=journey', who: 'all', words: 'journey timeline single csp history lookup' },
  { title: 'Scheme messages (SARA)', section: 'Partners', to: '/sara-digest', who: 'all', words: 'sara scheme digest focus pmjjby pmsby apy' },
  { title: 'Sheet syncs', section: 'Partners', to: '/sheet-syncs', who: 'all', words: 'google sheet sync import data calling sheet' },
  { title: 'Harness: what is built and what is saved', section: 'Harness', to: '/harness', who: 'staff', words: 'harness telemetry context memory saved stores tables what is built layers pipeline logs data model lineage' },
  { title: 'Impact: is TARA, TARA + RM, or neither moving the numbers', section: 'Agents', to: '/impact', who: 'staff', words: 'impact attribution tara rm calls messages effect who is moving the numbers credit judgement helping working' },
  { title: 'Insights: what the agent found about each CSP and scheme, by situation', section: 'Agents', to: '/insights', who: 'staff', words: 'insights scenarios situations diagnosis quiet stopped selling peer gap terminal payment fatigue recommendation evidence' },
  { title: 'Agents overview', section: 'Agents', to: '/agents', who: 'staff', words: 'agents health running helpers eric eyes sara planner' },
  { title: 'How the agents connect (tables diagram)', section: 'Agents', to: '/agents', who: 'staff', words: 'er diagram database tables connection agents schema keys' },
  { title: 'Commission estimate and last month against the real sheet (on the Dashboard)', section: 'Dashboard', to: '/dashboard', who: 'staff', words: 'commission estimate earned forecast november october sheet actual prediction upload target crore' },
  { title: 'Live agent activity', section: 'Agents', to: '/agent-pipeline', who: 'all', words: 'live pipeline plans acknowledged' },
  { title: 'Plans to review', section: 'Agents', to: '/plans', who: 'all', words: 'plans review approve acknowledge queue' },
  { title: 'Automation rules', section: 'Agents', to: '/jobs', who: 'all', words: 'jobs rules automations playbooks pause run daily partner check performance review' },
  { title: 'Feed an agent', section: 'Partners', to: '/hierarchy?tab=feed', who: 'all', words: 'feed chat ask agent message targets' },
  { title: 'System health and problems', section: 'Agents', to: '/watchdog', who: 'all', words: 'watchdog problems errors alerts health failed' },
  { title: 'Activity log — who did what', section: 'Agents', to: '/activity', who: 'staff', words: 'audit history approvals who did what log' },
  { title: 'Workspace — ask or change something', section: 'Workspace', to: '/workspace', who: 'staff', words: 'chat ask claude invite approve proposals business change' },
  { title: 'Settings', section: 'Settings', to: '/settings', who: 'staff', words: 'goal names costs limit team templates data sources sample demo llm' },
  { title: 'Add a business', section: 'Settings', to: '/onboarding', who: 'operator', words: 'onboard new business create admin login' },
];
