import React, { useEffect, useMemo, useState } from 'react';
import { NavLink, Route, Routes, Navigate, useParams, useLocation } from 'react-router-dom';
import { DashboardApp } from '../features/dashboard/DashboardApp';
import { AgentPipelinePage } from '../features/dashboard/AgentPipelinePage';
import { MessageLogPage } from '../features/dashboard/MessageLogPage';
import { SaraDigestPage } from '../features/dashboard/SaraDigestPage';
import { WatchdogPage } from '../features/dashboard/WatchdogPage';
import { HierarchyHub } from '../features/hierarchy/HierarchyHub';
import { HarnessPage } from '../features/harness/HarnessPage';
import { CallsHarnessPage } from '../features/harness/CallsHarnessPage';
import { TelemetryPage } from '../features/harness/TelemetryPage';
import { ImpactPage } from '../features/impact/ImpactPage';
import { InsightsPage } from '../features/insights/InsightsPage';
import { CampaignsPage } from '../features/campaigns/CampaignsPage';
import { RmPlanPage } from '../features/dashboard/RmPlanPage';
import { WorkspacePage } from '../features/workspace/WorkspacePage';
import { GuestShell } from '../features/workspace/GuestShell';
import { LoginDayPage } from '../features/loginDay/LoginDayPage';
import { useAttentionCount } from './useAttentionCount';
import { ActivityPage } from '../features/activity/ActivityPage';
import { AgentsOverviewPage } from '../features/agents/AgentsOverviewPage';
import { WithGroupNav } from '../features/agents/AgentGroupNav';
import { SchedulePage } from '../features/schedule/SchedulePage';
import { EntitiesApp } from '../features/entities/EntitiesApp';
import { JobsApp } from '../features/jobs/JobsApp';
import { SheetSyncsApp } from '../features/sheetSyncs/SheetSyncsApp';
import { PlansApp } from '../features/plans';
import { SettingsApp } from '../features/settings';
import { SessionProvider as EntitiesSessionProvider } from '../features/entities/session/SessionContext';
import {
  useShellSession,
  toPlansViewer,
  toEntitiesSession,
  toSettingsViewer,
  type ShellSession,
} from './session';
import { useBusinessRefs } from './useBusinessRefs';
import { logout } from './auth';
import { LoginPage } from '../features/auth/LoginPage';
import { SetPasswordPage } from '../features/auth/SetPasswordPage';
import { RmDashboard } from '../features/rm/RmDashboard';
import { OnboardingWizard } from '../features/onboarding/OnboardingWizard';
import { AppFrame, SHELL_NAV } from '../shell';
import { SectionTabs } from './SectionTabs';
import { ConnectorsPage } from '../features/connectors/ConnectorsPage';
import { FindPage } from './FindPage';
import { SECTIONS, isStaffRole, visibleSections } from './sections';
import type { BusinessRef } from '../features/plans/types';
import '../features/entities/design-tokens.css';
import '../styles/tokens.css';
import '../styles/cardtheme.css';
import './app-shell.css';

/**
 * Route-level auth guard (docs/frontend-session-integration.md §4.1) — and the
 * component `main.tsx` mounts. Renders a boot splash while the first `/session`
 * fetch is in flight, the login screen (and nothing else) when signed out, or
 * the full authenticated shell (`AuthenticatedShell`) once a real session
 * resolves. Kept under the name `AppShell` so the entry point needs no change.
 */
/** The old pages (feed an agent, growing or slipping, one partner's journey) now live as tabs of the Hierarchy page; old links land on the right tab and keep their query. */
function ToHub({ tab }: { tab: 'feed' | 'map' | 'growth' | 'journey' }) {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  q.set('tab', tab);
  return <Navigate to={`/hierarchy?${q.toString()}`} replace />;
}

export function AppShell() {
  const state = useShellSession();

  if (state.status === 'bootstrapping') {
    return <div className="boot-splash">Loading…</div>;
  }

  if (state.status === 'anon') {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  // A login an admin made opens only after its owner chooses their own password.
  if (state.session.mustChangePassword) {
    return <SetPasswordPage email={state.session.userName} />;
  }

  // RM accounts get their own dedicated, minimal shell (per explicit user
  // request: RMs log in and see only their own daily call list + revenue
  // target — not the full business_admin/operator nav, which they have no
  // API access to anyway; every /api/v1/rm/* route is RM-only).
  if (state.session.role === 'rm') {
    return <RmDashboard onSignOut={() => logout()} />;
  }

  // A guest was invited to one Workspace conversation by email and has no TARA login: they get the Workspace and nothing else.
  if (state.session.role === 'workspace_guest') {
    return <GuestShell email={state.session.userName} onSignOut={() => logout()} />;
  }

  return <AuthenticatedShell session={state.session} />;
}

/**
 * The authenticated app shell: a nav, and the route table that mounts each
 * designed feature as-is via its existing export
 * (docs/frontend-composition.md §1.2). Only ever mounted once a real session
 * exists (`AppShell` above), so it no longer needs to defend itself. The only
 * place that adapts the canonical session to each feature's prop shape.
 */
export function AuthenticatedShell({ session }: { session: ShellSession }) {
  const businesses = useBusinessRefs();
  const attention = useAttentionCount(session.role === 'operator' || session.role === 'business_admin');

  // The actor contract carries no business name (auth-api-contract.md §4); it is
  // resolved here, client-side, from the already-fetched business list — display
  // only, nothing authorizes off it (docs/frontend-session-integration.md §6).
  const resolved = useMemo<ShellSession>(
    () => ({
      ...session,
      businessName: session.businessId
        ? businesses.find((b) => b.id === session.businessId)?.name ?? null
        : null,
    }),
    [session, businesses],
  );

  // Role-gate the canonical rail nav: Settings stays operator/business_admin
  // only (docs/DESIGN-CHANGE.md §6.2). The rail authorises nothing itself — the
  // caller (here) filters the items this viewer may see before passing them in.
  // Settings itself is placed LAST in the rail (per explicit user request
  // 2026-09-07) — pulled out of SHELL_NAV's own order and appended after
  // every other item below, instead of sitting right after Plans.
  const isStaff = isStaffRole(resolved.role);
  const [findOpen, setFindOpen] = useState(false);
  // Ctrl+K (or "/" when not typing in a field) opens "Find a page" from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /^(input|textarea|select)$/i.test((e.target as HTMLElement)?.tagName ?? '') || (e.target as HTMLElement)?.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFindOpen(true); }
      else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); setFindOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The left bar is short and built from the app map (sections.ts): one icon per question a person asks.
  const ICONS: Record<string, React.ReactNode> = {
    today: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></svg>
    ),
    messages: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
    ),
    calls: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z" /></svg>
    ),
    harness: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 3 7.5 12 12l9-4.5z" /><path d="m3 12 9 4.5 9-4.5" /><path d="m3 16.5 9 4.5 9-4.5" /></svg>
    ),
    workspace: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></svg>
    ),
  };
  const BUILT_IN: Record<string, 'dashboard' | 'entities' | 'agentActivity' | 'settings'> = { partners: 'entities', agents: 'agentActivity', settings: 'settings' };
  const nav = visibleSections(resolved.role).map((sec) => ({
    to: isStaff ? sec.entry.staff : sec.entry.other,
    label: sec.title,
    icon: ICONS[sec.key] ?? (BUILT_IN[sec.key] as 'dashboard' | 'entities' | 'agentActivity' | 'settings') ?? ('dashboard' as const),
    testid: sec.key === 'today' && !isStaff ? 'nav-dashboard' : sec.testid,
    badge: sec.key === 'today' ? attention : undefined,
    alsoActiveFor: sec.paths,
  }));

  return (
    <AppFrame
      onFind={() => setFindOpen(true)}
      nav={nav}
      user={{ name: resolved.userName, title: resolved.role }}
      onSignOut={() => logout()}
    >
      <main className="app-main">
        <SectionTabs role={resolved.role} />
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/today" element={<Navigate to="/dashboard?view=today" replace />} />
          <Route path="/message-connectors" element={<ConnectorsPage area="messages" />} />
          <Route path="/call-connectors" element={<ConnectorsPage area="calls" />} />
          <Route path="/usage" element={<Navigate to="/dashboard" replace />} />
          <Route path="/do-not-contact" element={<Navigate to="/messages" replace />} />
          <Route path="/activity" element={<WithGroupNav group="health" role={resolved.role}><ActivityPage /></WithGroupNav>} />
          <Route path="/dashboard" element={<DashboardApp viewer={toEntitiesSession(resolved)} />} />
          <Route
            path="/entities"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <EntitiesApp />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/plans"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <PlansApp viewer={toPlansViewer(resolved)} businesses={businesses} />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/plans/:planId"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <PlanRoute session={resolved} businesses={businesses} />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/settings"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <SettingsApp viewer={toSettingsViewer(resolved)} />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/jobs"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <WithGroupNav group="health" role={resolved.role}><JobsApp /></WithGroupNav>
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/sheet-syncs"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <SheetSyncsApp />
              </EntitiesSessionProvider>
            }
          />
          {/* /agent-activity no longer renders its own page — per explicit user
              request 2026-09-09 ("the dashboard should be one only in the home
              page"), its content moved onto the real Dashboard on Home instead
              of staying a second, confusingly-similar page. This redirect just
              keeps an old bookmark/link landing somewhere real. */}
          <Route path="/agent-activity" element={<Navigate to="/agents" replace />} />
          <Route
            path="/schedule"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <SchedulePage />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/agents"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <AgentsOverviewPage />
              </EntitiesSessionProvider>
            }
          />
          <Route path="/agent-map" element={<Navigate to="/agents" replace />} />
          <Route path="/commission" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="/agent-pipeline"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <AgentPipelinePage />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/messages"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <MessageLogPage />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/sara-digest"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <SaraDigestPage />
              </EntitiesSessionProvider>
            }
          />
          <Route path="/csp-journey" element={<ToHub tab="journey" />} />
          <Route path="/agent-effectiveness" element={<ToHub tab="feed" />} />
          <Route
            path="/campaigns"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <CampaignsPage />
                </EntitiesSessionProvider>
              ) : <Navigate to="/dashboard" replace />
            }
          />
          <Route
            path="/insights"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <WithGroupNav group="learning" role={resolved.role}><InsightsPage /></WithGroupNav>
                </EntitiesSessionProvider>
              ) : <Navigate to="/dashboard" replace />
            }
          />
          <Route
            path="/impact"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <WithGroupNav group="learning" role={resolved.role}><ImpactPage /></WithGroupNav>
                </EntitiesSessionProvider>
              ) : <Navigate to="/dashboard" replace />
            }
          />
          <Route
            path="/telemetry"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <TelemetryPage />
                </EntitiesSessionProvider>
              ) : <Navigate to="/dashboard" replace />
            }
          />
          <Route
            path="/calls-harness"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <CallsHarnessPage />
                </EntitiesSessionProvider>
              ) : <Navigate to="/dashboard" replace />
            }
          />
          <Route
            path="/harness"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <HarnessPage />
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/hierarchy"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <HierarchyHub />
              </EntitiesSessionProvider>
            }
          />
          <Route path="/growth" element={<ToHub tab="growth" />} />
          <Route
            path="/rm-plan"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <RmPlanPage />
              </EntitiesSessionProvider>
            }
          />
          <Route path="/feed-agent" element={<ToHub tab="feed" />} />
          <Route
            path="/watchdog"
            element={
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <WithGroupNav group="health" role={resolved.role}><WatchdogPage /></WithGroupNav>
              </EntitiesSessionProvider>
            }
          />
          <Route
            path="/workspace"
            element={
              resolved.role === 'operator' || resolved.role === 'business_admin' ? (
                <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                  <WorkspacePage />
                </EntitiesSessionProvider>
              ) : (
                <Navigate to="/dashboard" replace />
              )
            }
          />
          <Route
            path="/login-day"
            element={resolved.role === 'operator' ? (
              <EntitiesSessionProvider value={toEntitiesSession(resolved)}>
                <LoginDayPage />
              </EntitiesSessionProvider>
            ) : <Navigate to="/dashboard" replace />}
          />
          <Route
            path="/onboarding"
            element={resolved.role === 'operator' ? <OnboardingWizard /> : <Navigate to="/dashboard" replace />}
          />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>
      <FindPage open={findOpen} onClose={() => setFindOpen(false)} role={resolved.role} />
    </AppFrame>
  );
}

function PlanRoute({
  session,
  businesses,
}: {
  session: ShellSession;
  businesses: BusinessRef[];
}) {
  const { planId } = useParams();
  return (
    <PlansApp
      viewer={toPlansViewer(session)}
      businesses={businesses}
      initialPlanId={planId}
    />
  );
}
