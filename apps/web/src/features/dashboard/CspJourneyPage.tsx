import React, { useEffect, useMemo, useState } from 'react';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { listMicroEntrepreneurs } from '../entities/api/microEntrepreneurs';
import type { MicroEntrepreneur } from '../entities/types';
import { getCspJourney, getInsightRunDetail, getInsightsOverview } from './api/dashboard';
import { Badge, Card, InfoPop } from '../../ui/cards';
import '../../ui/cards.css';
import './growth.css';
import type { CspHierarchy, CspJourneyResponse, CspJourneyStep, InsightRunDetail, InsightRunEvaluation, InsightsOverviewRow } from './types';

const ACTOR_COLOR: Record<CspJourneyStep['actor'], string> = {
  'Per-Goal Planner': '#6d5ef0',
  'CSP Focus Agent': '#0ea5a5',
  'Auto-Ack Agent': '#3b82f6',
  'Human reviewer': '#8b5cf6',
  'Nudge Sender': '#d97706',
  'Insights Agent': '#dc2626',
  'RM Planner': '#0f766e',
  RM: '#64748b',
};

const AVATARS = ['#0a84c6', '#12905a', '#d9730d', '#7a5af0', '#0f766e', '#c2410c', '#be185d', '#4f6b8a'];
const initials = (name: string) => name.split(/s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const avatarColor = (name: string) => AVATARS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATARS.length];
const Avatar = ({ name }: { name: string }) => <span className="gr-av" style={{ background: avatarColor(name) }} aria-hidden="true">{initials(name)}</span>;

function fmtTime(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

const SEVERITY_LABEL: Record<string, string> = { high: 'Needs attention soon', medium: 'Worth watching', low: 'All fine' };

// Turns the raw evaluation facts into a sentence a non-technical reader can
// follow — no directive_type codes, no "applied: true", just what happened
// and why.
function describeEvaluation(ev: InsightRunEvaluation): string {
  if (!ev.recommendation) {
    return `The AI looked at ${ev.product_name} and didn't find anything worth changing. It said: "${ev.assessment}"`;
  }
  const action = ev.recommendation.directive_type === 'priority_change' ? 'raise how urgently this is followed up on' : 'change the tone of the message';
  const base = `The AI looked at ${ev.product_name} and said: "${ev.assessment}" — so it suggested the app should ${action} ("${ev.recommendation.instruction}").`;
  if (!ev.applied) {
    return `${base} This wasn't put into action this time — the app only acts on its top few suggestions per review, and this one didn't make the cut.`;
  }
  if (ev.feedback_status === 'active') {
    return `${base} This IS currently in effect${ev.effective_until ? `, until ${new Date(ev.effective_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}.`;
  }
  if (ev.feedback_status === 'revoked') {
    return `${base} This was put into action, but a later review has since replaced it with a new conclusion.`;
  }
  return `${base} This was put into action for a while, but that time window has now ended.`;
}

function InsightRunPanel({ runId, businessId, onClose }: { runId: string; businessId: string | undefined; onClose: () => void }) {
  const [detail, setDetail] = useState<InsightRunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    getInsightRunDetail(runId, { business_id: businessId ?? undefined })
      .then(setDetail)
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load this review.'))
      .finally(() => setLoading(false));
  }, [runId, businessId]);

  // A fixed overlay, not an in-flow sidebar: a CSP's timeline can run to 80+
  // steps, so a panel that merely sits "beside" or "after" that content in
  // normal flow would only become visible after scrolling past all of it.
  // Fixed positioning makes it appear immediately regardless of where the
  // page is currently scrolled to.
  return (
    <>
      <div className="gr-overlay" onClick={onClose} />
      <div className="gr-panel" role="dialog" aria-label="What the AI actually found">
      <div className="gr-panel-head">
        <h2>What the AI actually found</h2>
        <button type="button" className="cd-link-btn" onClick={onClose}>
          Close
        </button>
      </div>

      {loading && <EmptyState message="Loading…" />}
      {error && <ErrorState message={error} />}

      {detail && !loading && (
        <div>
          {detail.run.status === 'failed' && (
            <div className="gr-fail">
              The AI tried to review {detail.recipient?.name ?? 'this CSP'} but the review itself couldn't run
              {detail.run.error ? `: "${detail.run.error}"` : '.'} Nothing changed because of this — it will simply try again on its
              next scheduled run.
            </div>
          )}

          {detail.evaluations.length === 0 && detail.run.status !== 'failed' && (
            <EmptyState message="No details recorded for this review." />
          )}

          {detail.evaluations.map((ev, i) => (
            <div key={i} className="gr-eval">
              <div className="gr-eval-top">
                <b>{ev.product_name}</b>
                <Badge tone={ev.severity === 'high' ? 'bad' : ev.severity === 'medium' ? 'warn' : 'good'}>{SEVERITY_LABEL[ev.severity] ?? ev.severity}</Badge>
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.5 }}>{describeEvaluation(ev)}</div>
            </div>
          ))}
        </div>
      )}
      </div>
    </>
  );
}

function recommendationLabel(row: InsightsOverviewRow): string {
  if (!row.recommendation) return 'No change suggested';
  return row.recommendation.directive_type === 'priority_change'
    ? `Raise priority — "${row.recommendation.instruction}"`
    : `Change tone — "${row.recommendation.instruction}"`;
}

/**
 * "Which CSP has been given which insight, by name" — a flat, always-visible
 * summary across every CSP the Insights Agent has reviewed, newest first.
 * This is the answer to "I can't easily tell which insight a CSP got" —
 * instead of clicking into each CSP's own timeline one at a time, every
 * insight is listed here with the real partner name up front; clicking a
 * row jumps straight into that CSP's full journey.
 */
function InsightsOverviewSection({
  businessId,
  onSelectCsp,
}: {
  businessId: string | undefined;
  onSelectCsp: (meId: string) => void;
}) {
  const [rows, setRows] = useState<InsightsOverviewRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    getInsightsOverview({ business_id: businessId, limit: 20 })
      .then((res) => {
        setRows(res.data);
        setTotalCount(res.page.total_count);
        setNextCursor(res.page.next_cursor);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load insights.'))
      .finally(() => setLoading(false));
  }, [businessId]);

  const loadMore = () => {
    if (!businessId || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    getInsightsOverview({ business_id: businessId, limit: 20, cursor: nextCursor })
      .then((res) => {
        setRows((prev) => [...prev, ...res.data]);
        setNextCursor(res.page.next_cursor);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
      .finally(() => setLoadingMore(false));
  };

  if (!businessId) return null;

  return (
    <Card title="Recent insights — every CSP" right={<InfoPop label="How is this worked out?"><p>The AI reviews each partner's products now and then. Every review is listed here with the partner's name; click a row to open that partner's full journey.</p></InfoPop>}>
      {loading && <EmptyState message="Loading…" />}
      {error && <ErrorState message={error} />}
      {!loading && !error && rows.length === 0 && <EmptyState message="No insights recorded yet." />}
      {!loading && !error && rows.length > 0 && (
        <div className="gr-tablewrap">
          <table className="gr-table">
            <thead>
              <tr>
                <th>CSP</th>
                <th>Product</th>
                <th>What the AI found</th>
                <th>Suggested</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.id}
                  className="click"
                  tabIndex={0}
                  onClick={() => onSelectCsp(row.micro_entrepreneur_id)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter') onSelectCsp(row.micro_entrepreneur_id); }}
                >
                  <td>
                    <div className="gr-person">
                      <Avatar name={row.micro_entrepreneur_name} />
                      <div><b>{row.micro_entrepreneur_name}</b><small>{row.external_ref}</small></div>
                    </div>
                  </td>
                  <td>{row.product_name}</td>
                  <td style={{ maxWidth: 260 }}>{row.assessment}</td>
                  <td style={{ maxWidth: 220 }}>
                    {row.recommendation ? recommendationLabel(row) : <span className="cd-text">{recommendationLabel(row)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="gr-hint">
            Showing {rows.length} of {totalCount} — click a row to open that CSP's full journey.
          </div>
          {nextCursor && (
            <div style={{ display: 'flex', justifyContent: 'center', margin: '12px 0' }}>
              <button type="button" className="cd-link-btn" disabled={loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading…' : `Load more (${rows.length} of ${totalCount})`}
              </button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const STATE_COLOR: Record<string, string> = {
  ok: '#127a38',
  pending: '#8a6410',
  none: '#7a6f64',
  withheld: '#7a6f64',
  mismatch: '#c0392b',
  failed: '#c0392b',
  unavailable: '#c0392b',
};

/**
 * The agent hierarchy for ONE CSP, top to bottom: data -> decide -> gate ->
 * deliver -> oversee. Same pipeline as the timeline below, but showing each
 * layer's live state (including layers that have nothing yet for this CSP).
 */
function HierarchyPanel({ hierarchy }: { hierarchy: CspHierarchy }) {
  if (!hierarchy.layers.length) {
    return hierarchy.error ? <ErrorState message={`Hierarchy unavailable: ${hierarchy.error}`} /> : null;
  }
  return (
    <div data-testid="csp-hierarchy">
    <Card title="How the agents are handling this CSP">
      {hierarchy.layers.map((layer, li) => (
        <div key={layer.key} className="gr-layer">
          <div className="gr-layer-head">
            <b>{layer.title}</b>
            <span className="cd-text">{layer.blurb}</span>
          </div>
          <div className="gr-layer-items">
            {layer.items.map((it) => (
              <div key={it.name} className="gr-item">
                <span className="gr-dot" style={{ background: STATE_COLOR[it.state] ?? '#7a6f64' }} />
                <b>{it.name}</b>
                {it.at && <span className="cd-text"> · {fmtTime(it.at)}</span>}
                <div className="gr-detail">{it.detail}</div>
                {Object.keys(it.facts).length > 0 && (
                  <div className="gr-facts">
                    {Object.entries(it.facts)
                      .filter(([, v]) => v !== null && v !== '')
                      .map(([k, v]) => { const t = String(v).replace(/s+/g, ' '); return `${k}: ${t.length > 140 ? `${t.slice(0, 140)}…` : t}`; })
                      .join('  ·  ')}
                  </div>
                )}
              </div>
            ))}
          </div>
          {li < hierarchy.layers.length - 1 && <div style={{ marginLeft: 3, color: 'var(--cd-faint, #8a98a8)' }} aria-hidden="true">↓</div>}
        </div>
      ))}
    </Card>
    </div>
  );
}

/**
 * "Like a human carrying a file from desk to desk" — for ONE CSP, the full
 * chronological trail of every real agent decision: the Per-Goal Planner's
 * own rationale for each plan version, who acknowledged it and why that was
 * judged safe, the CSP Focus Agent's own considered-list reasoning, the
 * Nudge Sender's real outcome, and the Insights Agent's own recorded
 * evaluation. GET /dashboard/csp-journey (apps/server/src/dashboard/index.js)
 * assembles this from real rows; every `detail` line below is a direct
 * quote of what that agent actually wrote, not synthesized commentary.
 */
export function CspJourneyPage() {
  const { businessId, picker } = useBusinessScope();
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<MicroEntrepreneur[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [journey, setJourney] = useState<CspJourneyResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openInsightRunId, setOpenInsightRunId] = useState<string | null>(null);

  const filters = useMemo(() => ({ business_id: businessId, q: search || undefined, limit: 20 }), [businessId, search]);

  useEffect(() => {
    if (!businessId) return;
    listMicroEntrepreneurs(filters)
      .then((res) => setOptions(res.data))
      .catch(() => setOptions([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, search]);

  const load = (meId: string) => {
    setLoading(true);
    setError(null);
    getCspJourney(meId, { business_id: businessId })
      .then(setJourney)
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load this CSP\'s journey.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (selectedId && businessId) load(selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, businessId]);

  const ME = journey?.micro_entrepreneur;
  const goalsText = journey ? journey.goals.map((g) => `${g.product_name || g.title} (${g.pace_status})`).join(' · ') || 'none' : '';

  return (
    <div className="cd cd-light" data-testid="csp-journey-page">
      <header className="cd-bar">
        <div>
          <h1>One partner's journey</h1>
          <div className="cd-bar-sub">Pick one CSP and follow every real step, in order — who decided what, who signed off, and what actually went out.</div>
        </div>
        <div className="cd-bar-space" />
        {picker}
        <input
          className="gr-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search CSP by name or code…"
          aria-label="Search CSP by name or code…"
        />
      </header>

      {!selectedId && (
        <div className="gr-card-gap">
          <InsightsOverviewSection businessId={businessId} onSelectCsp={setSelectedId} />
        </div>
      )}

      {!selectedId && (
        <div className="gr-card-gap">
          <Card title="Pick a CSP">
            {options.length === 0 && <EmptyState message="No CSPs match this filter." />}
            <ul className="gr-list">
              {options.map((me) => (
                <li
                  key={me.id}
                  tabIndex={0}
                  onClick={() => setSelectedId(me.id)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter') setSelectedId(me.id); }}
                >
                  <div className="gr-person">
                    <Avatar name={me.full_name} />
                    <div><b>{me.full_name}</b><small>{me.external_ref}</small></div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {selectedId && (
        <div className="gr-card-gap">
          <Card
            title={ME ? (
              <span className="gr-person"><Avatar name={ME.name} />{`${ME.name} (${ME.external_ref})`}</span>
            ) : 'Loading…'}
            right={(
              <button
                type="button"
                className="cd-link-btn"
                onClick={() => {
                  setSelectedId(null);
                  setJourney(null);
                }}
              >
                Pick a different CSP
              </button>
            )}
          >
            {error && <ErrorState message={error} onRetry={() => load(selectedId)} />}
            {loading && <EmptyState message="Loading journey…" />}
            {journey && !loading && <div className="cd-text">Goals: {goalsText}</div>}
          </Card>

          {journey && !loading && (
            <>
              {journey.hierarchy && <div className="gr-card-gap"><HierarchyPanel hierarchy={journey.hierarchy} /></div>}

              <div className="gr-card-gap">
                <Card title="Step by step" right={<InfoPop label="How is this worked out?"><p>Every line is what that agent actually wrote down at the time, oldest first. Where you see "Click to see what the AI found", that step opens the AI's own review.</p></InfoPop>}>
                  {journey.steps.length === 0 && <EmptyState message="No agent activity recorded for this CSP yet." />}

                  <ol className="gr-steps">
                    {journey.steps.map((s, i) => {
                      const clickable = s.actor === 'Insights Agent' && typeof s.meta.insight_run_id === 'string';
                      const open = () => { if (clickable) setOpenInsightRunId(s.meta.insight_run_id as string); };
                      return (
                        <li key={i} className="gr-step">
                          <div className="gr-rail">
                            <i style={{ background: ACTOR_COLOR[s.actor] }} />
                            {i < journey.steps.length - 1 && <span />}
                          </div>
                          <div
                            className={clickable ? 'gr-step-body click' : 'gr-step-body'}
                            onClick={open}
                            onKeyDown={clickable ? (ev) => { if (ev.key === 'Enter') open(); } : undefined}
                            tabIndex={clickable ? 0 : undefined}
                            role={clickable ? 'button' : undefined}
                          >
                            <div className="gr-step-top">
                              <b>{s.title}</b>
                              <span className="gr-tag" style={{ color: ACTOR_COLOR[s.actor] }}>{s.actor}</span>
                              {s.actor === 'Insights Agent' && Boolean(s.meta.insight_run_id) && (
                                <span className="cd-text" style={{ textDecoration: 'underline' }}>
                                  Click to see what the AI found →
                                </span>
                              )}
                            </div>
                            <div className="gr-step-time">{fmtTime(s.ts)}</div>
                            <div className="gr-step-detail">{s.detail}</div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </Card>
              </div>
            </>
          )}
        </div>
      )}

      {openInsightRunId && (
        <InsightRunPanel runId={openInsightRunId} businessId={businessId} onClose={() => setOpenInsightRunId(null)} />
      )}
    </div>
  );
}
