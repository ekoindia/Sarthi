import React from "react";
import type { AgentPlanSummary } from "../types";
import { formatDateTime } from "../formatters";
import { ChannelBadge, PlanStatusPill } from "./Badges";

export interface PlanTableProps {
  plans: AgentPlanSummary[];
  selectedPlanId?: string | null;
  onOpen: (planId: string) => void;
  onAcknowledge: (planId: string) => void;
  acknowledgingId: string | null;
}

function ActionButton({
  plan,
  acked,
  acknowledging,
  onOpen,
  onAcknowledge,
  testIdPrefix,
}: {
  plan: AgentPlanSummary;
  acked: boolean;
  acknowledging: boolean;
  onOpen: (planId: string) => void;
  onAcknowledge: (planId: string) => void;
  testIdPrefix: string;
}) {
  return !acked && plan.status !== "failed" ? (
    <button
      type="button"
      className="eko-btn eko-btn--sm eko-btn--primary"
      disabled={acknowledging}
      onClick={() => onAcknowledge(plan.id)}
      data-testid={`${testIdPrefix}-${plan.id}`}
    >
      {acknowledging ? "…" : "Acknowledge"}
    </button>
  ) : (
    <button type="button" className="eko-btn eko-btn--sm" onClick={() => onOpen(plan.id)}>
      Open
    </button>
  );
}

// The flat, sortable-looking table from the reference mockup, in place of
// the CSP-grouped card board — one row per real AgentPlan. "Plan Name" has
// no real analogue (a plan is generated per Goal, not authored with its own
// name), so this shows the real Goal title with the real partner name as
// its subtitle — the closest honest substitute, not an invented label.
//
// Below 720px the 7-column table silently overflowed sideways (only
// Plan/Business/Status stayed visible, with no scroll affordance, and long
// goal titles wrapped into very tall rows) — a real "doesn't use the whole
// screen" bug, not just a style nit. Two renderings of the same rows exist
// below; CSS (plans.css) shows exactly one at a time by viewport width.
export function PlanTable({ plans, selectedPlanId, onOpen, onAcknowledge, acknowledgingId }: PlanTableProps) {
  return (
    <>
      <div className="eko-ptable-wrap eko-ptable-wrap--desktop">
        <table className="eko-ptable">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Business</th>
              <th>Status</th>
              <th>Channel</th>
              <th>Owner</th>
              <th>Last updated</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {plans.map((plan) => {
              const selected = plan.id === selectedPlanId;
              const acked = plan.status === "verified" && !!plan.acknowledged_by;
              return (
                <tr
                  key={plan.id}
                  className={`eko-ptable__row${selected ? " eko-ptable__row--selected" : ""}`}
                  onClick={() => onOpen(plan.id)}
                  data-testid={`plan-row-${plan.id}`}
                >
                  <td>
                    <div className="eko-ptable__name">
                      {plan.is_new_since_review && <span className="eko-ptable__newdot" aria-hidden />}
                      {plan.goal_title ?? "Untitled goal"}
                    </div>
                    <div className="eko-ptable__sub">
                      {plan.micro_entrepreneur_name ?? "Unknown partner"}
                      {plan.micro_entrepreneur_ref ? ` · ${plan.micro_entrepreneur_ref}` : ""}
                    </div>
                  </td>
                  <td>{plan.business_name ?? "—"}</td>
                  <td>
                    <PlanStatusPill status={plan.status} />
                  </td>
                  <td>
                    <ChannelBadge channel={plan.recommended_channel} />
                  </td>
                  <td>
                    {acked ? (
                      <span title={plan.acknowledged_at ? formatDateTime(plan.acknowledged_at) : undefined}>
                        {plan.acknowledged_by}
                      </span>
                    ) : (
                      <span className="eko-ptable__unowned">Unacknowledged</span>
                    )}
                  </td>
                  <td className="eko-mono eko-ptable__updated">{formatDateTime(plan.last_planned_at)}</td>
                  <td className="eko-ptable__actions" onClick={(e) => e.stopPropagation()}>
                    <ActionButton
                      plan={plan}
                      acked={acked}
                      acknowledging={acknowledgingId === plan.id}
                      onOpen={onOpen}
                      onAcknowledge={onAcknowledge}
                      testIdPrefix="acknowledge"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="eko-pcards-mobile">
        {plans.map((plan) => {
          const selected = plan.id === selectedPlanId;
          const acked = plan.status === "verified" && !!plan.acknowledged_by;
          return (
            <div
              key={plan.id}
              className={`eko-pcardm${selected ? " eko-pcardm--selected" : ""}`}
              onClick={() => onOpen(plan.id)}
              data-testid={`plan-row-mobile-${plan.id}`}
            >
              <div className="eko-pcardm__top">
                <div className="eko-pcardm__name">
                  {plan.is_new_since_review && <span className="eko-ptable__newdot" aria-hidden />}
                  {plan.goal_title ?? "Untitled goal"}
                </div>
                <PlanStatusPill status={plan.status} />
              </div>
              <div className="eko-pcardm__sub">
                {plan.micro_entrepreneur_name ?? "Unknown partner"}
                {plan.micro_entrepreneur_ref ? ` · ${plan.micro_entrepreneur_ref}` : ""}
                {plan.business_name ? ` · ${plan.business_name}` : ""}
              </div>
              <div className="eko-pcardm__meta">
                <ChannelBadge channel={plan.recommended_channel} />
                <span className="eko-mono">{formatDateTime(plan.last_planned_at)}</span>
              </div>
              <div className="eko-pcardm__foot" onClick={(e) => e.stopPropagation()}>
                <span className={acked ? undefined : "eko-ptable__unowned"}>
                  {acked ? plan.acknowledged_by : "Unacknowledged"}
                </span>
                <ActionButton
                  plan={plan}
                  acked={acked}
                  acknowledging={acknowledgingId === plan.id}
                  onOpen={onOpen}
                  onAcknowledge={onAcknowledge}
                  testIdPrefix="acknowledge-mobile"
                />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
