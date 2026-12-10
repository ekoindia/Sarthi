import React from 'react';
import { GoalTypeTag, PaceStatusPill } from '../../entities/components/StatusBadges';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import type { DashboardGoalRow } from '../types';

function fmt(value: number, unit: string): string {
  if (unit === 'inr') return `₹${value.toLocaleString('en-IN')}`;
  return `${value}${unit === 'percent' ? '%' : ''}`;
}

/** api-contract §9.2 — segmented Goal table, the drill-down surface behind the KPI tiles. */
export function GoalsTable({
  rows,
  totalCount,
  loading,
  error,
  onRetry,
}: {
  rows: DashboardGoalRow[];
  totalCount: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
        <h3 style={{ margin: 0 }}>Goals in this slice</h3>
        <span className="efd-tb-count">{totalCount} goals</span>
      </div>
      {error && <ErrorState message={error} onRetry={onRetry} />}
      {!error && !loading && rows.length === 0 && <EmptyState message="No goals match the current filters." />}
      {!error && (loading || rows.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Goal</th>
                <th>Partner</th>
                <th>Product / Activity</th>
                <th>Type</th>
                <th>Progress</th>
                <th>Pace</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {rows.map((g) => (
                <tr key={g.id}>
                  <td>
                    <b>{g.title}</b>
                    <div className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      {g.external_ref}
                    </div>
                  </td>
                  <td>
                    {g.micro_entrepreneur.full_name}
                    {g.micro_entrepreneur.tier && <span className="efd-tag" style={{ marginLeft: 6 }}>{g.micro_entrepreneur.tier}</span>}
                  </td>
                  <td>{g.product_activity.name}</td>
                  <td>
                    <GoalTypeTag type={g.goal_type} />
                  </td>
                  <td style={{ minWidth: 150 }}>
                    <div className={`efd-track efd-pace-${g.pace_status}`}>
                      <i style={{ width: `${Math.min(100, g.progress_pct)}%` }} />
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)', marginTop: 3 }}>
                      {fmt(g.progress_value, g.unit)} / {fmt(g.target_value, g.unit)} · {Math.round(g.progress_pct)}%
                    </div>
                  </td>
                  <td>
                    <PaceStatusPill pace={g.pace_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
