import React from "react";
import type { Channel, GoalType, PaceStatus, PlanStatus, Priority } from "../types";
import {
  CHANNEL_LABEL,
  PACE_LABEL,
  PLAN_STATUS_LABEL,
  PRIORITY_LABEL,
} from "../formatters";

export function PlanStatusPill({ status }: { status: PlanStatus }) {
  return (
    <span className={`eko-pill eko-pill--${status}`}>
      <span className="eko-pill__dot" />
      {PLAN_STATUS_LABEL[status]}
    </span>
  );
}

export function PaceBadge({ pace }: { pace: PaceStatus }) {
  return <span className={`eko-pace eko-pace--${pace}`}>{PACE_LABEL[pace]}</span>;
}

const CHANNEL_ICON_PATH: Record<Channel, React.ReactNode> = {
  sms: (
    <>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M6 9l6 4 6-4" />
    </>
  ),
  whatsapp: <path d="M12 3a9 9 0 0 0-7.7 13.6L3 21l4.5-1.2A9 9 0 1 0 12 3Z" />,
  email: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M4 7l8 6 8-6" />
    </>
  ),
  call: (
    <path d="M5 4h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5V17a2 2 0 0 1-2 2A14 14 0 0 1 3 6a2 2 0 0 1 2-2Z" />
  ),
};

export function ChannelIcon({ channel }: { channel: Channel }) {
  return (
    <svg
      className="eko-channel-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {CHANNEL_ICON_PATH[channel]}
    </svg>
  );
}

export function ChannelBadge({ channel }: { channel: Channel }) {
  return (
    <span className={`eko-chanbadge eko-chanbadge--${channel}`}>
      <ChannelIcon channel={channel} />
      {CHANNEL_LABEL[channel]}
      {channel === "call" && <span className="eko-chanbadge__scrutiny">higher scrutiny</span>}
    </span>
  );
}

export function PriorityTag({ priority }: { priority: Priority }) {
  return <span className={`eko-prio eko-prio--${priority}`}>{PRIORITY_LABEL[priority]}</span>;
}

export function GoalTypeTag({ goalType }: { goalType: GoalType }) {
  return (
    <span className={`eko-tag eko-tag--${goalType}`}>
      {goalType === "monthly_recurring" ? "Monthly" : "One-time"}
    </span>
  );
}
