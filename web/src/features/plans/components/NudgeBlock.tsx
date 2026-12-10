import React from "react";
import type { Nudge } from "../types";
import { formatDate, WITHHELD_REASON_LABEL } from "../formatters";
import { ChannelBadge, PriorityTag } from "./Badges";

export interface NudgeBlockProps {
  nudge: Nudge;
  sequence: number;
  /** Set when this plan's Call nudge is held by a per-Business "Call requires approval" guardrail. */
  pendingGuardrailApproval?: boolean;
}

const NUDGE_STATUS_LABEL: Record<Nudge["status"], string> = {
  planned: "Planned",
  included_in_export: "Included in today's export",
  withheld: "Withheld from export",
  sent: "Sent",
  send_failed: "Send failed",
};

export function NudgeBlock({ nudge, sequence, pendingGuardrailApproval }: NudgeBlockProps) {
  return (
    <div
      className={`eko-nblock eko-nblock--${nudge.channel}`}
      data-testid={`nudge-${nudge.id}`}
    >
      <div className="eko-nblock__top">
        <span className="eko-nblock__seq">{sequence}</span>
        <span className="eko-nblock__when">
          {formatDate(nudge.scheduled_for)}
          {nudge.goal_ref && <small> · {nudge.goal_ref}</small>}
        </span>
        <ChannelBadge channel={nudge.channel} />
        <PriorityTag priority={nudge.priority} />
        <span className="eko-grow" />
        <span className={`eko-nblock__status eko-nblock__status--${nudge.status}`}>
          {NUDGE_STATUS_LABEL[nudge.status]}
        </span>
      </div>
      <div className="eko-nblock__body">
        <div className="eko-nx eko-nx--what">
          <span className="eko-nx__k">What</span>
          <span className="eko-nx__txt">{nudge.what}</span>
        </div>
        <div className="eko-nx">
          <span className="eko-nx__k">How</span>
          <span className="eko-nx__txt">
            <ChannelBadge channel={nudge.channel} /> · {nudge.language}
          </span>
        </div>
        <div className="eko-nx">
          <span className="eko-nx__k">Why</span>
          <span className="eko-nx__txt">{nudge.why}</span>
        </div>
        <div className="eko-nx">
          <span className="eko-nx__k">CTA</span>
          <span className="eko-nx__txt">
            {nudge.cta}
            {nudge.cta_link && (
              <>
                {" "}
                ·{" "}
                <a href={nudge.cta_link} target="_blank" rel="noreferrer">
                  link
                </a>
              </>
            )}
          </span>
        </div>
      </div>
      <div className="eko-nblock__foot">
        {nudge.send_window && (
          <span className="eko-nblock__sw">
            Send window {nudge.send_window.earliest}–{nudge.send_window.latest} (
            {nudge.send_window.tz})
          </span>
        )}
        {nudge.status === "withheld" && nudge.withheld_reason && (
          <span className="eko-nblock__sw eko-nblock__sw--warn">
            {WITHHELD_REASON_LABEL[nudge.withheld_reason]}
          </span>
        )}
        <span className="eko-nblock__id">{nudge.id}</span>
      </div>
      {nudge.channel === "call" && pendingGuardrailApproval && (
        <div className="eko-callhold">
          <b>Call · pending operator approval.</b> This business requires approval before a
          Call is exported — this nudge is withheld from today's plan until approved.
        </div>
      )}
    </div>
  );
}
