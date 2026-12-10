import React, { useState } from 'react';
import { ChannelBadge } from '../../entities/components/StatusBadges';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import { ApiRequestError } from '../../entities/api/http';
import { acknowledgeAgentPlan } from '../api/agentPlans';
import type { AgentPlanSummary, PlanStatus, PlanStatusTotals } from '../types';

// A parked/failed plan's `rationale` carries a trailing " (<reason_token>)" —
// ports/sqliteDataStore.js#deriveWithheldReason's own machine-readable marker,
// re-parsed back into the structured `withheld_reason` field elsewhere (see
// web/src/features/plans/components/RationaleCard.tsx for the full plain-
// language treatment). Not meant for a reader, so it's stripped here too.
function cleanRationale(rationale: string): string {
  return rationale.replace(/\s*\([a-z_]+\)\s*$/, '');
}

const STATUS_LABEL: Record<PlanStatus, string> = {
  verified: 'Verified',
  running: 'Running',
  parked: 'Parked',
  failed: 'Failed',
};

export function PlanStatusPill({ status }: { status: PlanStatus }) {
  return (
    <span className={`efd-pill efd-st-${status}`}>
      <span className="efd-pd" />
      {STATUS_LABEL[status]}
    </span>
  );
}

/**
 * The "totals" strip — functional-spec §7.5 AC2: Parked and Failed are always
 * both populated and mutually exclusive, read from one API response so the UI
 * can never show them out of sync with each other.
 */
export function PlanStatusTotalsStrip({
  totals,
  active,
  onSelect,
}: {
  totals: PlanStatusTotals;
  active?: PlanStatus;
  onSelect: (status: PlanStatus | undefined) => void;
}) {
  const order: PlanStatus[] = ['verified', 'running', 'parked', 'failed'];
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
      {order.map((status) => (
        <button
          key={status}
          type="button"
          className={`efd-pill efd-st-${status}`}
          style={{
            cursor: 'pointer',
            fontSize: 12.5,
            padding: '5px 11px',
            outline: active === status ? '2px solid var(--efd-brand)' : 'none',
            outlineOffset: 1,
          }}
          onClick={() => onSelect(active === status ? undefined : status)}
        >
          <span className="efd-pd" />
          {totals[status]} {STATUS_LABEL[status]}
        </button>
      ))}
    </div>
  );
}

/**
 * The "easily see, notice, and acknowledge" surface (PRD §5.3, functional-spec
 * §7.1) operationalized on the dashboard: newest/most-changed plans first,
 * with the underlying why cited, and an inline Acknowledge action. Full plan
 * detail, diff, and Nudge-the-Agent feedback live on the Agent Plan Review
 * surfaces owned by a different track — this panel intentionally does not
 * duplicate them, only the lightweight review signal.
 */
export function PlansPanel({
  plans,
  loading,
  error,
  onRetry,
  onAcknowledged,
}: {
  plans: AgentPlanSummary[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onAcknowledged: () => void;
}) {
  const [acking, setAcking] = useState<string | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);

  const acknowledge = async (plan: AgentPlanSummary) => {
    setAcking(plan.id);
    setAckError(null);
    try {
      await acknowledgeAgentPlan(plan.id);
      onAcknowledged();
    } catch (err) {
      setAckError(
        err instanceof ApiRequestError
          ? err.status === 409
            ? 'This plan changed since it was loaded — refreshing.'
            : err.message
          : 'Failed to acknowledge plan',
      );
      onRetry();
    } finally {
      setAcking(null);
    }
  };

  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (!loading && plans.length === 0) return <EmptyState message="No plans match the current filters." />;

  return (
    <div>
      {ackError && (
        <div className="efd-empty" style={{ padding: '8px 0', color: 'var(--efd-parked-fg)', textAlign: 'left' }}>
          {ackError}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {loading && plans.length === 0 && <EmptyState message="Loading…" />}
        {plans.map((plan) => (
          <div
            key={plan.id}
            className="efd-panel"
            style={{ padding: 14, borderColor: plan.is_new_since_review ? 'var(--efd-brand)' : undefined }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <PlanStatusPill status={plan.status} />
                <ChannelBadge channel={plan.recommended_channel} />
                {plan.is_new_since_review && (
                  <span className="efd-pill efd-st-running" style={{ background: 'var(--efd-brand-soft)', color: 'var(--efd-brand-strong)', borderColor: 'var(--efd-brand)' }}>
                    <span className="efd-pd" style={{ background: 'var(--efd-brand-strong)' }} />
                    New / changed
                  </span>
                )}
                <span className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                  goal {plan.goal_id} · v{plan.version}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 11.5, color: 'var(--efd-ink-mute)' }}>{plan.nudge_count} nudge(s) planned</span>
                {plan.acknowledged_at ? (
                  <span className="efd-tag" style={{ color: 'var(--efd-verified-fg)' }}>
                    ✓ Acknowledged
                  </span>
                ) : (
                  <button
                    type="button"
                    className="efd-btn efd-sm"
                    disabled={acking === plan.id}
                    onClick={() => acknowledge(plan)}
                  >
                    {acking === plan.id ? 'Acknowledging…' : 'Acknowledge'}
                  </button>
                )}
              </div>
            </div>
            <p style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--efd-ink-soft)' }}>{cleanRationale(plan.rationale)}</p>
            <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)', marginTop: 6 }}>Planned for {plan.planned_for}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
