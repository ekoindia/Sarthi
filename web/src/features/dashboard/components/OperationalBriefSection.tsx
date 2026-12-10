import React, { useEffect, useState } from 'react';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import { ApiRequestError } from '../../entities/api/http';
import { getOperationalBrief } from '../api/dashboard';
import type { DashboardFilters, OperationalHeadBrief, OperationalPriority, TierHealth } from '../types';

const SEVERITY_COLOR: Record<OperationalPriority['severity'], string> = {
  critical: 'var(--efd-failed-fg, #b3261e)',
  high: 'var(--efd-amber, #b06a00)',
  medium: 'var(--efd-ink-mute, #6b7280)',
  low: 'var(--efd-ink-mute, #6b7280)',
};

const SEVERITY_LABEL: Record<OperationalPriority['severity'], string> = {
  critical: 'Needs attention today',
  high: 'Worth a look this week',
  medium: 'Keep an eye on it',
  low: 'Low priority',
};

const TIER_COLOR: Record<string, string> = {
  'Diamond CSP': '#5b8def',
  'Gold CSP': '#c9971f',
  'Silver CSP': '#8a94a6',
  'Bronze CSP': '#b0703a',
  'Basic CSP': '#9ca3af',
};

function tierDotColor(tier: string) {
  return TIER_COLOR[tier] || '#9ca3af';
}

function healthLabel(pct: number | null) {
  if (pct === null) return 'No active targets yet';
  if (pct >= 70) return `${pct}% healthy`;
  if (pct >= 40) return `${pct}% healthy — mixed`;
  return `${pct}% healthy — struggling`;
}

/**
 * The Operational Head Agent's daily brief — per explicit user request
 * 2026-09-16/17: it should represent how the business is actually
 * structured (real partner tiers). Per explicit user request 2026-10-06 the
 * per-RM cards were removed from this page: RM work now lives under
 * Agents > RM Plan, and every flagged item needs a real action, not just a
 * sentence — clicking "View affected partners" filters the real Goals list
 * below to exactly those partners. Redesigned to show the 3 most urgent
 * items by default (a non-technical reader shouldn't have to parse a wall
 * of red pills) with the rest one click away.
 */
export function OperationalBriefSection({
  filters,
  onViewGoal,
}: {
  filters: DashboardFilters;
  onViewGoal: (productActivityId: string, productName: string) => void;
}) {
  const [data, setData] = useState<OperationalHeadBrief | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = () => {
    setLoading(true);
    setError(null);
    getOperationalBrief(filters)
      .then(setData)
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load the operational brief.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!filters.business_id && !filters.business_ids?.length) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.business_id, JSON.stringify(filters.business_ids)]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (loading && !data) return <EmptyState message="Loading today's brief…" />;
  if (!data) return null;

  const visible = showAll ? data.priorities : data.priorities.slice(0, 3);
  const hiddenCount = data.priorities.length - visible.length;

  return (
    <div className="efd-panel" style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 2 }}>
        <h3 style={{ margin: 0 }}>Today's Brief</h3>
        <span className="efd-hint">{new Date(data.generated_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
      </div>
      <p className="efd-hint" style={{ marginBottom: 16 }}>
        What actually needs attention right now, in plain terms — click any item to see exactly who's affected.
      </p>

      {/* Real structure: partner tiers */}
      {data.tier_breakdown.length > 0 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
          {data.tier_breakdown.map((t: TierHealth) => (
            <div
              key={t.tier}
              style={{
                flex: '1 1 140px',
                minWidth: 130,
                border: '1px solid var(--efd-line)',
                borderRadius: 8,
                padding: '10px 12px',
                background: 'var(--efd-bg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: tierDotColor(t.tier), display: 'inline-block' }} />
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t.tier.replace(' CSP', '')}</span>
              </div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{t.partner_count}</div>
              <div style={{ fontSize: 11.5, color: 'var(--efd-ink-mute)' }}>partners · {healthLabel(t.health_pct)}</div>
            </div>
          ))}
        </div>
      )}

      {data.priorities.length === 0 ? (
        <div style={{ padding: '10px 14px', borderRadius: 8, background: 'var(--efd-bg)', fontSize: 13.5, color: 'var(--efd-ink-mute)' }}>
          Nothing urgent right now — every tracked scheme is within a healthy range.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {visible.map((p, i) => (
              <div
                key={i}
                style={{
                  borderLeft: `3px solid ${SEVERITY_COLOR[p.severity]}`,
                  borderRadius: 6,
                  padding: '10px 14px',
                  background: 'var(--efd-card)',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 700, color: SEVERITY_COLOR[p.severity], textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 2 }}>
                  {SEVERITY_LABEL[p.severity]}
                </div>
                <div style={{ fontWeight: 700, marginBottom: 3 }}>{p.headline}</div>
                <div style={{ fontSize: 13, color: 'var(--efd-ink-mute)', marginBottom: 6 }}>{p.detail}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--efd-ink-mute)', flex: 1 }}>{p.recommended_action}</div>
                  {p.product_activity_id && (
                    <button
                      type="button"
                      className="efd-btn efd-sm"
                      onClick={() => onViewGoal(p.product_activity_id!, p.product_name || p.headline)}
                    >
                      View affected partners →
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          {hiddenCount > 0 && (
            <button
              type="button"
              className="efd-btn efd-sm"
              style={{ marginTop: 10 }}
              onClick={() => setShowAll(true)}
            >
              Show {hiddenCount} more
            </button>
          )}
          {showAll && data.priorities.length > 3 && (
            <button type="button" className="efd-btn efd-sm" style={{ marginTop: 10 }} onClick={() => setShowAll(false)}>
              Show fewer
            </button>
          )}
        </>
      )}
    </div>
  );
}
