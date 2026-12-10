import React from "react";
import type { AgentPlanDetail } from "../types";
import { explainPlan, formatDateTime } from "../formatters";
import { ChannelBadge } from "./Badges";

export function RationaleCard({ plan }: { plan: AgentPlanDetail }) {
  return (
    <div className="eko-rationale">
      <h3>
        <span className="eko-rationale__icon" aria-hidden>
          ✦
        </span>
        {plan.withheld_reason ? "Why nothing is being sent" : "What's being sent, and why"}
      </h3>
      <p className="eko-rationale__body">{explainPlan(plan)}</p>
      <div className="eko-rationale__meta">
        <span className="eko-mtag">
          Channel <ChannelBadge channel={plan.recommended_channel} />
        </span>
        <span className="eko-mtag">
          Messages sent this window <b>{plan.nudge_count_in_window}</b>
        </span>
        <span className="eko-mtag">
          Last checked <b>{formatDateTime(plan.last_planned_at)}</b>
        </span>
        <span className="eko-mtag">
          Plan version <b>v{plan.version}</b>
        </span>
      </div>
    </div>
  );
}
