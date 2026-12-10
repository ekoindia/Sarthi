import React from "react";
import type { AgentFeedback } from "../types";
import { formatDateTime } from "../formatters";

const DIRECTIVE_LABEL: Record<AgentFeedback["directive_type"], string> = {
  channel_restriction: "Channel restriction",
  suppress_contact: "Suppress contact",
  priority_change: "Priority change",
  tone: "Tone / content",
  other: "Other",
};

export interface FeedbackTrailProps {
  items: AgentFeedback[];
  loading: boolean;
  currentPlanId: string;
}

export function FeedbackTrail({ items, loading, currentPlanId }: FeedbackTrailProps) {
  if (loading) {
    return <div className="eko-skel" style={{ height: 48 }} />;
  }
  if (items.length === 0) {
    return <p className="eko-fnone">No feedback has been given to the agent for this goal yet.</p>;
  }
  return (
    <div className="eko-ftrail">
      {items.map((fb) => {
        const appliedHere = fb.applied_in_plan_ids.includes(currentPlanId);
        const hasAnyEffect = fb.applied_in_plan_ids.length > 0;
        return (
          <div className="eko-fitem" key={fb.id} data-testid={`feedback-${fb.id}`}>
            <div className="eko-fitem__top">
              <b>{DIRECTIVE_LABEL[fb.directive_type]}</b>
              <span className={`eko-tag eko-tag--scope-${fb.scope}`}>{fb.scope.replace("_", " ")}</span>
              {fb.status !== "active" && <span className="eko-tag">{fb.status}</span>}
              <span className="eko-fitem__when">{formatDateTime(fb.effective_from)}</span>
            </div>
            <div className="eko-fitem__reason">{fb.instruction}</div>
            <div className={`eko-fitem__effect${appliedHere ? "" : " eko-fitem__effect--muted"}`}>
              {appliedHere
                ? "Reflects in this plan's current version."
                : hasAnyEffect
                ? `Applied to ${fb.applied_in_plan_ids.length} other plan version${
                    fb.applied_in_plan_ids.length === 1 ? "" : "s"
                  }, not this one.`
                : "No applicable effect yet this cycle."}
            </div>
          </div>
        );
      })}
    </div>
  );
}
