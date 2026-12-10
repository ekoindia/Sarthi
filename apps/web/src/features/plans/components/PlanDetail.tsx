import React, { useState } from "react";
import { useAgentPlanDetail } from "../hooks/useAgentPlanDetail";
import { useAgentFeedbackTrail } from "../hooks/useAgentFeedbackTrail";
import { initials } from "../formatters";
import { PlanStatusPill } from "./Badges";
import { GoalProgress } from "./GoalProgress";
import { NextActionBanner } from "./NextActionBanner";
import { RationaleCard } from "./RationaleCard";
import { NudgeBlock } from "./NudgeBlock";
import { FeedbackTrail } from "./FeedbackTrail";
import { VersionDiff } from "./VersionDiff";
import { MessageHistory } from "./MessageHistory";
import { NudgeAgentPanel } from "./NudgeAgentPanel";
import { useToast } from "./Toast";

export interface PlanDetailProps {
  planId: string;
  onBack: () => void;
}

export function PlanDetail({ planId, onBack }: PlanDetailProps) {
  const {
    plan,
    loading,
    error,
    acknowledging,
    approving,
    versions,
    versionsLoading,
    reload,
    acknowledge,
    guardrailApprove,
  } = useAgentPlanDetail(planId);
  const trail = useAgentFeedbackTrail(
    plan?.business_id ?? null,
    plan?.goal_id ?? null,
    plan?.micro_entrepreneur_id ?? null
  );
  const [feedbackPanelOpen, setFeedbackPanelOpen] = useState(false);
  const { notify } = useToast();

  if (loading && !plan) {
    return (
      <div className="eko-detail">
        <div className="eko-skel" />
        <div className="eko-skel" style={{ width: "70%" }} />
      </div>
    );
  }

  if (!plan) {
    return (
      <div className="eko-detail">
        <button type="button" className="eko-crumbs__back" onClick={onBack}>
          ← Back to Review Queue
        </button>
        <div className="eko-alert eko-alert--error">
          {error ?? "This plan could not be found."}
        </div>
      </div>
    );
  }

  const acked = plan.status === "verified" && !!plan.acknowledged_by;

  async function handleAcknowledge() {
    await acknowledge();
    notify("Plan acknowledged.");
  }

  async function handleGuardrailApprove() {
    await guardrailApprove();
    notify("Call nudge approved for today's export.");
  }

  return (
    <div className="eko-detail" data-testid="plan-detail">
      <div className="eko-crumbs">
        <button type="button" onClick={onBack}>
          ← Review Queue
        </button>
        <span className="eko-crumbs__sep">/</span>
        <span>{plan.micro_entrepreneur_name ?? plan.micro_entrepreneur_id}</span>
      </div>

      <div className="eko-dhead">
        <div className="eko-dhead__av">{initials(plan.micro_entrepreneur_name ?? "??")}</div>
        <div className="eko-dhead__main">
          <div className="eko-dhead__title">
            {plan.micro_entrepreneur_name ?? "Unknown partner"}
            <PlanStatusPill status={plan.status} />
            {plan.is_new_since_review && <span className="eko-pcard__new-flag eko-pcard__new-flag--static">New</span>}
          </div>
          <div className="eko-dhead__sub">
            <span className="eko-mono">{plan.micro_entrepreneur_ref}</span>
            {plan.business_name && <span>{plan.business_name}</span>}
            <span>Planned for {plan.planned_for}</span>
            <span className="eko-mono">v{plan.version}</span>
          </div>
        </div>
        <div className="eko-dhead__actions">
          {!acked && plan.status !== "failed" && (
            <button
              type="button"
              className="eko-btn eko-btn--primary"
              disabled={acknowledging}
              onClick={handleAcknowledge}
              data-testid="detail-acknowledge"
            >
              {acknowledging ? "Acknowledging…" : "Acknowledge plan"}
            </button>
          )}
          {plan.pending_guardrail_approval && (
            <button
              type="button"
              className="eko-btn eko-btn--danger"
              disabled={approving}
              onClick={handleGuardrailApprove}
              data-testid="detail-approve-call"
            >
              {approving ? "Approving…" : "Approve Call for export"}
            </button>
          )}
          <button
            type="button"
            className="eko-btn"
            onClick={() => setFeedbackPanelOpen(true)}
            data-testid="open-nudge-agent"
          >
            Nudge the Agent
          </button>
        </div>
      </div>

      {error && <div className="eko-alert eko-alert--error">{error}</div>}

      <NextActionBanner plan={plan} />

      {plan.goal_title && plan.goal_type && plan.goal_pace_status && (
        <div className="eko-dgoals">
          <GoalProgress
            title={plan.goal_title}
            goalType={plan.goal_type}
            progressValue={plan.goal_progress_value ?? 0}
            targetValue={plan.goal_target_value ?? 0}
            unit={plan.goal_unit}
            pace={plan.goal_pace_status}
            periodLabel={plan.goal_period_label}
          />
        </div>
      )}

      <RationaleCard plan={plan} />

      <VersionDiff plan={plan} previousVersion={versions[0]} />

      <MessageHistory plan={plan} versions={versions} versionsLoading={versionsLoading} />

      <div className="eko-dcols">
        <div className="eko-panel">
          <div className="eko-panel__head">
            <h3>Nudge sequence</h3>
          </div>
          <p className="eko-panel__sub">
            {plan.nudges.length} nudge{plan.nudges.length !== 1 ? "s" : ""} · what / how / why /
            CTA, per PRD §5.1
          </p>
          {plan.nudges.length === 0 ? (
            <div className="eko-empty">
              No nudges in this plan — see the reason above.
            </div>
          ) : (
            plan.nudges.map((n, i) => (
              <NudgeBlock
                key={n.id}
                nudge={n}
                sequence={i + 1}
                pendingGuardrailApproval={plan.pending_guardrail_approval}
              />
            ))
          )}
        </div>

        <div className="eko-panel">
          <div className="eko-panel__head">
            <h3>Nudge-the-Agent feedback trail</h3>
          </div>
          <p className="eko-panel__sub">Every steering directive given for this goal/partner.</p>
          <FeedbackTrail items={trail.items} loading={trail.loading} currentPlanId={plan.id} />
        </div>
      </div>

      {feedbackPanelOpen && (
        <NudgeAgentPanel
          plan={plan}
          onClose={() => setFeedbackPanelOpen(false)}
          onSubmitted={() => {
            setFeedbackPanelOpen(false);
            reload();
            trail.reload();
          }}
        />
      )}
    </div>
  );
}
