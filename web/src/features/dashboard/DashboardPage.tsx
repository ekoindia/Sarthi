import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import type { Session } from '../entities/types';
import { useBusinesses } from '../entities/hooks/useBusinesses';
import { FilterBar } from './components/FilterBar';
import { KpiRow, KpiTile } from './components/KpiTile';
import { ChannelMixCard } from './components/ChannelMixCard';
import { ExportStatusBadge } from './components/ExportStatusBadge';
import { TrendChart } from './components/TrendChart';
import { PlansPanel, PlanStatusTotalsStrip } from './components/PlansPanel';
import { GoalsTable } from './components/GoalsTable';
import { AgentActivitySection } from './components/AgentActivitySection';
import { OperationalBriefSection } from './components/OperationalBriefSection';
import { CommandCenter } from './components/CommandCenter';
import { MetricTiles } from './components/MetricTiles';
import { CircleCampaign } from './components/CircleCampaign';
import { apiRequest } from '../entities/api/http';
import { Fold } from './components/Fold';
import { AgentFloor } from './components/AgentFloor';
import { SavedSegmentsBar } from './components/SavedSegmentsBar';
import { useUrlFilters } from './hooks/useUrlFilters';
import { useDashboardGoals, useDashboardPlans, useDashboardSummary, useDashboardTrend } from './hooks/useDashboardData';
import { useDashboardSegments } from './hooks/useDashboardSegments';
import { useDashboardSession } from './hooks/useDashboardSession';
import type { PlanStatus } from './types';
import { TodayPage } from '../today/TodayPage';
import { UsageStrip } from './components/UsageStrip';
import { ProductProjection } from './components/ProductProjection';
import { DASHBOARD_PARTS, useDashboardLayout } from './useDashboardLayout';
import './mission-control.css';

function pct(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return '—';
  return `${value.toFixed(1)}%`;
}

/** The India time, ticking every second. Only this small piece re-renders each second, not the whole dashboard. */
export function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const date = now.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
  return <span className="mc-clock" aria-label="Current time in India" data-testid="live-clock">{date} · <b>{time}</b> IST</span>;
}

export interface DashboardPageProps {
  /** Host-shell-supplied real session; when omitted, resolved from `GET /api/v1/session`. */
  viewer?: Session;
}

/**
 * Platform-wide segmented dashboard (PRD §6, functional-spec §7). One
 * screen — platform-wide and segmented are the same view with filters
 * applied, not two screens, per product-ia.md §4.1/§4.2 screens 2–3.
 *
 * Never renders with an implicit Operator/all-businesses identity: until the
 * real session (`viewer`, or a self-fetched `GET /api/v1/session`) resolves,
 * this shows a loading state rather than data scoped to a default identity
 * (AC-B2/AC-B3, §7.5 AC1).
 */
export function DashboardPage({ viewer }: DashboardPageProps = {}) {
  // All hooks below run on every render, in the same order, regardless of
  // whether the real session has resolved yet — the "not ready" branch is a
  // conditional *render*, not a conditional hook call (Rules of Hooks). While
  // `session` is null, `fixed`/`filters` fall back to an unscoped shape, but
  // that transient state is never rendered (see the guard at the bottom): the
  // server independently re-derives scope from the authenticated actor
  // regardless of what filters the client sends, so no cross-tenant data is
  // ever displayed even if the in-flight request landed before session did.
  const fetchedSession = useDashboardSession(!!viewer);
  const session = viewer ?? fetchedSession;
  const { businesses } = useBusinesses();

  const isOperator = session ? session.role === 'operator' : false;

  // For a non-operator, `fixed` must pin *every* business-scoping key the query
  // vocabulary has (business_id AND business_ids), not just business_id — else a
  // URL like `?business_ids=biz-other` (the operator-only multi-select filter)
  // would survive the `{...state, ...fixed}` merge in useUrlFilters and reach the
  // API alongside the caller's own business_id (AC-COV9b: client always scopes to
  // the caller's own business, never lets another business id leak into a request).
  const fixed = useMemo(
    () => (!session || isOperator ? {} : { business_id: session.businessId ?? undefined, business_ids: undefined }),
    [session, isOperator],
  );
  const { filters, setFilter, setFilters, clear } = useUrlFilters(fixed);

  // An Operator's real "All businesses" default (nothing picked yet) has to
  // be sent to the server as an EXPLICIT `business_ids=all`, or every real
  // scoped endpoint here (dashboard/index.js#requireScope) rejects the
  // request outright with "A businessId within your scope is required" —
  // there is no implicit "no scope means everything" fallback server-side,
  // by design (an omitted scope is ambiguous between "forgot to pick" and
  // "really mean all"). `effectiveFilters` carries that explicit default
  // into every real data fetch below; the bare `filters` (never carrying
  // the injected default) still drives the FilterBar/URL/SavedSegmentsBar
  // UI, so "All businesses" still reads as genuinely unset there, not as a
  // saved/selected value.
  const effectiveFilters = useMemo(
    () => (isOperator && !filters.business_id && !filters.business_ids?.length ? { ...filters, business_ids: ['all'] } : filters),
    [filters, isOperator],
  );

  const goalsSectionRef = useRef<HTMLDivElement>(null);
  const [briefFilterLabel, setBriefFilterLabel] = useState<string | null>(null);
  const handleViewGoal = (productActivityId: string, productName: string) => {
    // Merge onto the CURRENT filters (setFilters replaces state wholesale) —
    // otherwise clicking a brief item would silently wipe the Business
    // picker and every other filter already set on the page.
    setFilters({ ...filters, product_activity_id: productActivityId, pace_status: 'at_risk' });
    setBriefFilterLabel(productName);
    setTab('goals');
    setTimeout(() => goalsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const clearBriefFilter = () => {
    setFilters({ ...filters, product_activity_id: undefined, pace_status: undefined });
    setBriefFilterLabel(null);
  };

  const summary = useDashboardSummary(effectiveFilters, !!session);
  const plans = useDashboardPlans(effectiveFilters, 20, !!session);
  const goals = useDashboardGoals(effectiveFilters, 10, !!session);
  const earningsTrend = useDashboardTrend(effectiveFilters, 'earnings_mom', !!session);
  const achievementTrend = useDashboardTrend(effectiveFilters, 'goal_achievement_rate', !!session);
  const activityTrend = useDashboardTrend(effectiveFilters, 'activity_completion_rate', !!session);
  const segmentsState = useDashboardSegments();

  const scopedBusinessName = !isOperator ? businesses.find((b) => b.id === session?.businessId)?.name : undefined;

  const frequencyCap = useMemo(() => {
    if (!session) return undefined;
    if (!isOperator) return businesses.find((b) => b.id === session.businessId)?.nudge_frequency_cap;
    if (filters.business_ids?.length === 1) return businesses.find((b) => b.id === filters.business_ids?.[0])?.nudge_frequency_cap;
    return undefined; // multiple/no business selected — platform default applies, not a single number to show
  }, [session, isOperator, businesses, filters.business_ids]);

  const achievementSeries = useMemo(() => {
    const points = achievementTrend.data?.series ?? [];
    return [
      { key: 'monthly', label: 'Monthly goals', color: 'var(--efd-running-fg)', points: points.filter((p) => p.goal_type === 'monthly_recurring').map((p) => ({ period: p.period, value: p.value })) },
      { key: 'one_time', label: 'One-time goals', color: 'var(--efd-parked-fg)', points: points.filter((p) => p.goal_type === 'one_time').map((p) => ({ period: p.period, value: p.value })) },
    ];
  }, [achievementTrend.data]);

  const earningsSeries = useMemo(
    () => [{ key: 'earnings', label: 'MoM earnings movement', color: 'var(--efd-brand)', points: (earningsTrend.data?.series ?? []).map((p) => ({ period: p.period, value: p.value })) }],
    [earningsTrend.data],
  );

  const activitySeries = useMemo(
    () => [{ key: 'activity', label: 'Activity completion rate', color: 'var(--efd-gold)', points: (activityTrend.data?.series ?? []).map((p) => ({ period: p.period, value: p.value })) }],
    [activityTrend.data],
  );

  const setPlanStatusFilter = (status: PlanStatus | undefined) => setFilter('plan_status', status);

  // Mission control: a live IST clock, and the detail split into tabs instead of one long scroll.
  const [tab, setTab] = useState<'today' | 'goals' | 'trends' | 'agents'>('today');
  // An operator always lands on ONE business (the one used last, else the first), so nothing on this page quietly shows every business
  // mixed together. They can still pick "All businesses" on purpose; we only choose for them once, when the page opens.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (autoPicked.current || !isOperator || businesses.length === 0) return;
    autoPicked.current = true;
    if (filters.business_id || filters.business_ids?.length) return; // the link already named one
    let saved = '';
    try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* private window: just use the first */ }
    setFilter('business_id', (businesses.find((b) => b.id === saved) ?? businesses[0]).id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOperator, businesses]);
  // Two views of the same page: the full dashboard (default) and "Today" (the card summary of how the day and month are going).
  // Today is for operators, business admins and view-only leaders (who cannot approve or send anything on it: see TodayPage viewOnly).
  const inRouter = useInRouterContext();
  // eslint-disable-next-line react-hooks/rules-of-hooks -- the router context never changes while this page is mounted
  const locationSearch = inRouter ? useLocation().search : (typeof window !== 'undefined' ? window.location.search : '');
  // a view-only leader lands on Today: it greets them and holds the instruction box (they can switch to the full dashboard)
  const [view, setView] = useState<'full' | 'today'>(() => { const v = new URLSearchParams(locationSearch).get('view'); return v === 'today' || (v !== 'full' && session?.role === 'standard_user') ? 'today' : 'full'; });
  useEffect(() => { if (new URLSearchParams(locationSearch).get('view') === 'today') setView('today'); }, [locationSearch]);
  const canSeeToday = isOperator || session?.role === 'business_admin' || session?.role === 'standard_user';
  const layout = useDashboardLayout();
  const [customizing, setCustomizing] = useState(false);
  // one circle at a time: the Dashboard can be switched circle by circle, and the choice is remembered on this computer
  const [circle, setCircleState] = useState<string>(() => { try { return localStorage.getItem('tara.dashboard.circle') ?? ''; } catch { return ''; } });
  const [circles, setCircles] = useState<Array<{ circle: string; csps: number }>>([]);
  const circleBiz = effectiveFilters.business_id;
  useEffect(() => {
    if (!circleBiz || !canSeeToday) { setCircles([]); return; }
    let live = true;
    apiRequest<{ circles: Array<{ circle: string; csps: number }> }>('/org/campaign/circles', { query: { businessId: circleBiz } }).then((r) => { if (!live) return; const list = Array.isArray(r.circles) ? r.circles : []; setCircles(list); if (circle && list.length && !list.some((c) => c.circle === circle)) setCircleState(''); }).catch(() => { if (live) setCircles([]); });
    return () => { live = false; };
  }, [circleBiz, canSeeToday]); // eslint-disable-line react-hooks/exhaustive-deps
  const setCircle = (c: string) => { setCircleState(c); try { if (c) localStorage.setItem('tara.dashboard.circle', c); else localStorage.removeItem('tara.dashboard.circle'); } catch { /* not remembering is fine */ } };
  const switcher = canSeeToday ? (
    <label className="mc-viewpick">
      <span>View</span>
      <select value={view} onChange={(e) => setView(e.target.value as 'full' | 'today')} aria-label="Dashboard view" data-testid="view-select">
        <option value="full">Full dashboard</option>
        <option value="today">Today: day and month at a glance</option>
      </select>
    </label>
  ) : null;

  if (!session) {
    return (
      <div className="efd-root efd-dashboard">
        <div className="efd-empty" data-testid="dashboard-loading">
          Loading your session…
        </div>
      </div>
    );
  }

  if (canSeeToday && view === 'today') {
    return (
      <div data-testid="dashboard-today-view">
        <div className="mc-switchbar">{switcher}<LiveClock /></div>
        <TodayPage />
        {canSeeToday && <ProductProjection />}
        {canSeeToday && <UsageStrip />}
      </div>
    );
  }

  return (
    <div className="efd-root efd-dashboard mc" data-testid="mission-control">
      <header className="mc-bar">
        <div className="mc-brand">
          <span className="mc-live" aria-hidden="true" />
          <span className="mc-title">Mission Control</span>
          <span className="mc-sub">Dashboard</span>
          {canSeeToday && circles.length > 0 && (
            <select className="mc-pick" aria-label="Circle" value={circle} onChange={(e) => setCircle(e.target.value)} data-testid="circle-select">
              <option value="">All circles</option>
              {circles.map((c) => (<option key={c.circle} value={c.circle}>{c.circle} ({c.csps} CSPs)</option>))}
            </select>
          )}
          {isOperator && businesses.length > 1 ? (
            <select className="mc-pick" aria-label="Business" value={filters.business_id ?? ''} onChange={(e) => { setFilter('business_id', e.target.value || undefined); try { if (e.target.value) localStorage.setItem('tara.today.business', e.target.value); } catch { /* fine */ } }}>
              <option value="">All businesses</option>
              {businesses.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
          ) : (
            <span className="mc-scope">{isOperator ? businesses[0]?.name ?? 'All businesses' : scopedBusinessName ?? 'Your business'}</span>
          )}
        </div>
        <div className="mc-right">
          {switcher}
          <div className="mc-custom">
            <button type="button" className="mc-custom-btn" aria-expanded={customizing} onClick={() => setCustomizing((v) => !v)} data-testid="customize-btn">
              ⚙ Customize{layout.hidden.length > 0 ? ` (${layout.hidden.length} hidden)` : ''}
            </button>
            {customizing && (
              <div className="mc-custom-pop" role="dialog" aria-label="Choose what the Dashboard shows">
                <b>Show on the Dashboard</b>
                <p>Tick what you want to see. Your choice is remembered on this computer.</p>
                {DASHBOARD_PARTS.map((part) => (
                  <label key={part.key} className="mc-custom-row">
                    <input type="checkbox" checked={layout.shows(part.key)} onChange={() => layout.toggle(part.key)} />
                    <span><b>{part.label}</b><small>{part.help}</small></span>
                  </label>
                ))}
                <div className="mc-custom-foot">
                  <button type="button" className="mc-custom-link" onClick={layout.reset}>Show everything</button>
                  <button type="button" className="mc-custom-done" onClick={() => setCustomizing(false)}>Done</button>
                </div>
              </div>
            )}
          </div>
          <LiveClock />
          {summary.data?.export_status && <ExportStatusBadge status={summary.data.export_status} />}
        </div>
      </header>

      {circle && (
        <div className="mc-circle-note" role="status" data-testid="circle-note">
          Showing <b>{circle}</b> only. The CSP numbers, the pace against last month and the campaign are for this circle. The commission cards, projection, usage and cost are for the whole business, so they are hidden here.
          <button type="button" className="mc-custom-link" onClick={() => setCircle('')}>Show all circles</button>
        </div>
      )}
      <CommandCenter
        businessId={effectiveFilters.business_id}
        circle={circle || null}
        folded
        afterHero={(
          <>
            {canSeeToday && layout.shows('metrics') && <MetricTiles businessId={effectiveFilters.business_id} circle={circle || null} />}
            {circle && effectiveFilters.business_id && <CircleCampaign businessId={effectiveFilters.business_id} circle={circle} />}
            {!circle && layout.shows('floor') && <Fold id="floor" title="Agent floor" hint="the agents at work, live"><AgentFloor filters={effectiveFilters} /></Fold>}
          </>
        )}
        hide={circle ? [...layout.hidden, 'hero', 'tiles', 'push', 'estimate', 'rms', 'attention'] : layout.hidden}
      />

      {!circle && canSeeToday && layout.shows('products') && <Fold id="products" title="Products and their projection" hint="every product: target, so far, pace and where the month ends"><ProductProjection businessId={effectiveFilters.business_id} /></Fold>}
      {!circle && canSeeToday && layout.shows('usage') && <Fold id="usage" title="Usage and cost" hint="this month's WhatsApp, email, calls and what they cost"><UsageStrip businessId={effectiveFilters.business_id} /></Fold>}

      {layout.shows('more') && (
      <details className="mc-more" data-testid="mc-more">
        <summary>More detail: today's brief, goals, trends and agent activity</summary>
        <div className="mc-more-body">
      <nav className="mc-tabs" role="tablist" aria-label="Detail views">
        {([['today', 'Today'], ['goals', 'Goals'], ['trends', 'Trends'], ['agents', 'Agents']] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`mc-tab-${k}`} aria-selected={tab === k} aria-controls={`mc-pane-${k}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>

      <details className="mc-filters" data-testid="mc-filters">
        <summary>Filters and saved views</summary>
        <div>
          <SavedSegmentsBar
            segments={segmentsState.segments}
            currentFilters={filters}
            onApply={(next) => setFilters({ ...next, ...fixed })}
            onSave={segmentsState.save}
            onDelete={segmentsState.remove}
            canSavePlatform={isOperator}
          />
          <FilterBar filters={filters} setFilter={setFilter} clear={clear} session={session} businesses={businesses} />
        </div>
      </details>

      {summary.error && <div className="efd-empty" style={{ color: 'var(--efd-failed-fg)' }}>{summary.error}</div>}

      <section className="mc-pane" id="mc-pane-today" role="tabpanel" aria-labelledby="mc-tab-today" hidden={tab !== 'today'}>
        <OperationalBriefSection filters={effectiveFilters} onViewGoal={handleViewGoal} />

      <KpiRow>
        <KpiTile
          label="Partners messaged today"
          value={summary.data?.entrepreneurs_nudged_count ?? '—'}
          sub={`${pct(summary.data?.coverage_pct)} of the partners we needed to reach`}
        />
        <KpiTile
          label="Targets: still working / done"
          value={
            summary.data
              ? `${summary.data.goals_in_progress_count ?? '—'} / ${summary.data.goals_achieved_count ?? '—'}`
              : '—'
          }
          sub={
            summary.data?.goals_in_progress_by_type
              ? `Monthly targets ${summary.data.goals_in_progress_by_type.monthly_recurring} · One-time targets ${summary.data.goals_in_progress_by_type.one_time}`
              : undefined
          }
        />
        <KpiTile
          label="Messages planned today"
          value={summary.data?.plans_generated_count ?? '—'}
          sub={`${summary.data?.plans_pending_ack_count ?? 0} waiting for someone to approve`}
          tone={summary.data && summary.data.plans_pending_ack_count > 0 ? 'alert' : undefined}
          onClick={() => setPlanStatusFilter(undefined)}
        />
        <KpiTile
          label="Messages actually sent today"
          value={summary.data?.plans_executed_count ?? '—'}
          sub={
            summary.data && summary.data.plans_generated_count > 0
              ? `${Math.round((summary.data.plans_executed_count / summary.data.plans_generated_count) * 1000) / 10}% of today's planned messages went out`
              : 'A message that really went out, not just planned'
          }
        />
        <KpiTile
          label="Too-many-messages limit"
          value={pct(summary.data?.fatigue_pct)}
          sub={frequencyCap != null ? `We stop after ${frequencyCap} messages per window` : "We stop messaging someone once they've had enough"}
          tone={summary.data && summary.data.fatigue_pct > 0 ? 'alert' : 'up'}
        />
        <KpiTile
          label="How often staff step in"
          value={summary.data?.trust_signal_rate ?? '—'}
          unit="/ 1,000 messages"
          sub="How often someone corrected the assistant"
        />
        <KpiTile
          label="Other tasks completed"
          value={pct(summary.data?.activity_completion_pct)}
          sub="Not sales — things like submitting documents or topping up balance"
        />
      </KpiRow>

      <div className="efd-panel" style={{ marginBottom: 14 }}>
        <h3>Agent plans — see, notice, acknowledge</h3>
        <div className="efd-p-sub">Newest / most-changed first. Click a status to filter this slice.</div>
        {plans.data && (
          <PlanStatusTotalsStrip totals={plans.data.totals} active={filters.plan_status} onSelect={setPlanStatusFilter} />
        )}
        <PlansPanel
          plans={plans.data?.data ?? []}
          loading={plans.loading}
          error={plans.error}
          onRetry={plans.refetch}
          onAcknowledged={() => {
            plans.refetch();
            summary.refetch();
          }}
        />
      </div>

      </section>

      <section className="mc-pane" id="mc-pane-goals" role="tabpanel" aria-labelledby="mc-tab-goals" hidden={tab !== 'goals'}>
      <div className="efd-panel" style={{ marginBottom: 14 }} ref={goalsSectionRef}>
        {briefFilterLabel && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: 'var(--efd-brand-soft, var(--efd-bg))',
              border: '1px solid var(--efd-line)',
              borderRadius: 6,
              padding: '8px 12px',
              marginBottom: 10,
              fontSize: 13,
            }}
          >
            <span>
              Showing partners <b>at risk</b> on <b>{briefFilterLabel}</b> — from today's brief.
            </span>
            <button type="button" className="efd-btn efd-sm" onClick={clearBriefFilter}>
              Clear
            </button>
          </div>
        )}
        <GoalsTable
          rows={goals.data?.data ?? []}
          totalCount={goals.data?.total_count ?? 0}
          loading={goals.loading}
          error={goals.error}
          onRetry={goals.refetch}
        />
      </div>

      </section>

      <section className="mc-pane" id="mc-pane-trends" role="tabpanel" aria-labelledby="mc-tab-trends" hidden={tab !== 'trends'}>
      <div className="efd-grid-2">
        <div className="efd-panel">
          <h3>How earnings changed, month by month</h3>
          <div className="efd-p-sub">For partners we messaged, tracked over the last 6+ months.</div>
          <TrendChart series={earningsSeries} unitLabel="percent" formatValue={(v) => `${v.toFixed(1)}%`} />
        </div>
        <div className="efd-panel">
          <h3>How today's messages were sent</h3>
          <div className="efd-p-sub">Share of today's plans by recommended channel.</div>
          {summary.data ? <ChannelMixCard mix={summary.data.channel_mix} /> : <div className="efd-empty">Loading…</div>}
        </div>
      </div>

      <div className="efd-grid-2b">
        <div className="efd-panel">
          <h3>Goal achievement rate</h3>
          <div className="efd-p-sub">Monthly and One-time tracked separately — their dynamics differ.</div>
          <TrendChart series={achievementSeries} unitLabel="percent" formatValue={(v) => `${v.toFixed(0)}%`} />
        </div>
        <div className="efd-panel">
          <h3>Activity (non-sales) completion rate</h3>
          <div className="efd-p-sub">Document submission / balance top-up style goals.</div>
          <TrendChart series={activitySeries} unitLabel="percent" formatValue={(v) => `${v.toFixed(0)}%`} />
        </div>
      </div>

      </section>

      <section className="mc-pane" id="mc-pane-agents" role="tabpanel" aria-labelledby="mc-tab-agents" hidden={tab !== 'agents'}>
      <AgentActivitySection filters={effectiveFilters} />
      </section>
        </div>
      </details>
      )}
    </div>
  );
}
