import React from "react";
import type { AgentPlanDetail } from "../types";
import { formatDate, formatDateTime, PACE_LABEL, WITHHELD_REASON_PLAIN } from "../formatters";
import { ChannelBadge } from "./Badges";

/**
 * A withheld/parked plan never runs the composer (planner.js only calls the
 * reasoning layer once the fatigue/consent/quiet-hours gate lets it proceed —
 * running it anyway just to preview a message that will never send would
 * double every LLM call in the sweep for no operational benefit). So "what
 * was planned for today" here is built from the same progress facts already
 * on the plan — no extra backend call, no extra model cost.
 */
function describePlannedAction(plan: AgentPlanDetail): string {
  const parts: string[] = [];
  if (plan.goal_title) parts.push(`A reminder about ${plan.goal_title}`);
  else parts.push("A reminder to this partner");
  if (typeof plan.goal_progress_pct === "number") {
    parts.push(`currently at ${plan.goal_progress_pct}% of target`);
  }
  if (plan.goal_pace_status) parts.push(`pace ${PACE_LABEL[plan.goal_pace_status].toLowerCase()}`);
  return parts.join(" — ");
}

function describeWithheldAction(plan: AgentPlanDetail): string {
  const why = plan.withheld_reason ? WITHHELD_REASON_PLAIN[plan.withheld_reason] : "this plan is on hold";
  return `No message will be sent — ${why}.`;
}

/**
 * The single most important question when opening a plan: "is there a job,
 * when does it run, and which channel does it use" — surfaced right under the
 * header instead of requiring a scroll into the Nudge sequence panel below.
 */
export function NextActionBanner({ plan }: { plan: AgentPlanDetail }) {
  const upcoming = plan.nudges
    .filter((n) => n.status === "planned" || n.status === "included_in_export")
    .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))[0];

  if (upcoming) {
    return (
      <div className="eko-nextjob eko-nextjob--scheduled">
        <span className="eko-nextjob__label">Next job</span>
        <ChannelBadge channel={upcoming.channel} />
        <span className="eko-nextjob__when">{formatDateTime(upcoming.scheduled_for)}</span>
        <span className="eko-nextjob__what">{upcoming.what}</span>
      </div>
    );
  }

  const sent = plan.nudges
    .filter((n) => n.status === "sent")
    .sort((a, b) => b.scheduled_for.localeCompare(a.scheduled_for))[0];

  if (sent) {
    return (
      <div className="eko-nextjob eko-nextjob--sent">
        <span className="eko-nextjob__label">Last sent</span>
        <ChannelBadge channel={sent.channel} />
        <span className="eko-nextjob__when">{formatDateTime(sent.scheduled_for)}</span>
        <span className="eko-nextjob__what">{sent.what}</span>
      </div>
    );
  }

  return (
    <div className="eko-nextjob eko-nextjob--none">
      <span className="eko-nextjob__label">For {formatDate(plan.planned_for)}</span>
      <ChannelBadge channel={plan.recommended_channel} />
      <span className="eko-nextjob__what">
        {plan.withheld_reason ? describeWithheldAction(plan) : describePlannedAction(plan)}
      </span>
    </div>
  );
}
