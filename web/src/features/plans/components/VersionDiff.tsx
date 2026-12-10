import React, { useState } from "react";
import { getAgentPlan } from "../api";
import type { AgentPlanDetail, AgentPlanSummary } from "../types";
import { explainPlan } from "../formatters";
import { ChannelBadge } from "./Badges";

export interface VersionDiffProps {
  plan: AgentPlanDetail;
  previousVersion: AgentPlanSummary | undefined;
}

/**
 * Surfaces "changed since last review" (functional-spec §6.2 step 3 / agent-planning-spec
 * §6.5) — lets a reviewer pull up the prior version's rationale/channel/nudges alongside
 * the current one without leaving Plan Detail.
 */
export function VersionDiff({ plan, previousVersion }: VersionDiffProps) {
  const [expanded, setExpanded] = useState(false);
  const [previous, setPrevious] = useState<AgentPlanDetail | null>(null);
  const [loading, setLoading] = useState(false);

  if (!plan.is_new_since_review || !previousVersion) return null;

  async function toggle() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (!previous && previousVersion) {
      setLoading(true);
      try {
        // Real bug fixed 2026-09-10: each plan version is its OWN row with its
        // own `id` (agent_plan.id, not shared with the current row) — this used
        // to call getAgentPlan(plan.id, previousVersion.version), which the
        // server-side handler for GET /agent-plans/{id} ignores the `version`
        // query param on entirely, so it silently refetched the CURRENT plan
        // again and "Before"/"After" showed identical content.
        const detail = await getAgentPlan(previousVersion.id);
        setPrevious(detail);
      } finally {
        setLoading(false);
      }
    }
  }

  return (
    <div className="eko-diffbanner-wrap">
      <div className="eko-diffbanner">
        <div className="eko-diffbanner__icon" aria-hidden>
          ✓
        </div>
        <div>
          <div className="eko-diffbanner__title">Changed since last review</div>
          <div className="eko-diffbanner__sub">
            Was v{previousVersion.version}, now v{plan.version}.
          </div>
        </div>
        <span className="eko-grow" />
        <button type="button" className="eko-btn eko-btn--sm" onClick={toggle}>
          {expanded ? "Hide comparison" : "Compare with previous"}
        </button>
      </div>

      {expanded && (
        <div className="eko-diff-body">
          {loading && <div className="eko-skel" style={{ height: 80 }} />}
          {!loading && previous && (
            <div className="eko-diff-cols">
              <div className="eko-diff-col">
                <div className="eko-diff-col__label">Before · v{previous.version}</div>
                <p className="eko-diff-text">{explainPlan(previous)}</p>
                <ChannelBadge channel={previous.recommended_channel} />
              </div>
              <div className="eko-diff-col">
                <div className="eko-diff-col__label">After · v{plan.version}</div>
                <p className="eko-diff-text">{explainPlan(plan)}</p>
                <ChannelBadge channel={plan.recommended_channel} />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
