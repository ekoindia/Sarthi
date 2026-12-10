import type { AgentPlanSummary, Channel, PaceStatus, PlanStatus, Priority, WithheldReason } from "./types";

export function formatUnitValue(value: number, unit?: string): string {
  if (!unit || unit.toLowerCase() === "inr") {
    return "₹" + Number(value).toLocaleString("en-IN");
  }
  if (unit.toLowerCase() === "percent") return `${value}%`;
  return `${Number(value).toLocaleString("en-IN")} ${unit}`;
}

export function formatDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function formatDateTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const PLAN_STATUS_LABEL: Record<PlanStatus, string> = {
  verified: "Verified",
  running: "Running",
  parked: "Parked",
  failed: "Failed",
};

export const PACE_LABEL: Record<PaceStatus, string> = {
  on_track: "On track",
  at_risk: "At risk",
  achieved: "Achieved",
  missed: "Missed",
};

export const CHANNEL_LABEL: Record<Channel, string> = {
  sms: "SMS",
  whatsapp: "WhatsApp",
  email: "Email",
  call: "Call",
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

export const WITHHELD_REASON_LABEL: Record<WithheldReason, string> = {
  fatigue_cap: "Frequency cap reached",
  no_consent: "Partner has not consented to this channel",
  quiet_hours: "Falls inside partner's quiet hours",
  goal_already_achieved: "Goal already achieved this period",
  operator_suppressed: "Operator asked to hold contact",
  missing_contact: "No consented, contactable channel available",
  not_focus_this_period: "Not this CSP's chosen focus product this period",
  context_incomplete: "Not enough information on file yet",
};

// Same reasons as WITHHELD_REASON_LABEL above, worded as a plain sentence
// fragment (fits after "No message will be sent — ...") for a reader with no
// context on this app's internal terms — no enum names, no jargon like
// "consented/business-allowed/contactable channel".
export const WITHHELD_REASON_PLAIN: Record<WithheldReason, string> = {
  fatigue_cap: "they've already gotten the maximum number of messages allowed recently",
  no_consent: "they haven't agreed to be contacted this way yet",
  quiet_hours: "it's outside the hours we're allowed to contact them today",
  goal_already_achieved: "they've already hit their target for this period",
  operator_suppressed: "an operator asked us to pause contacting them",
  missing_contact: "we don't have a phone number or email on file that they've agreed to be contacted on",
  not_focus_this_period: "they're currently focused on a different goal",
  context_incomplete: "we don't have enough information about them yet to write a good message",
};

export function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, Math.round(pct)));
}

// A plain-English sentence explaining why nothing was sent — built fresh from
// this plan's own structured fields (withheld_reason, progress, pace), not
// the backend's `rationale` string, which is written for someone who already
// knows this app's internal terms (channel-eligibility rules, enum names).
// When the plan is actually proceeding (no withheld_reason), the backend's
// own rationale already describes the real content/reasoning behind this
// specific message, so that's shown as-is.
export function explainPlan(plan: AgentPlanSummary): string {
  if (!plan.withheld_reason) return plan.rationale;

  const who = plan.micro_entrepreneur_name || "this partner";
  const why = WITHHELD_REASON_PLAIN[plan.withheld_reason] || "this plan is on hold";
  let sentence = `No message will be sent to ${who} right now — ${why}.`;

  if (typeof plan.goal_progress_pct === "number") {
    sentence += ` They're currently at ${plan.goal_progress_pct}% of target`;
    if (plan.goal_pace_status) sentence += `, pace ${PACE_LABEL[plan.goal_pace_status].toLowerCase()}`;
    sentence += ".";
  }
  return sentence;
}

export function initials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}
