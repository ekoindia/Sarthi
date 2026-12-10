/**
 * Types for the Agent Plan Review & Nudge-Adjustment feature.
 * Mirrors docs/data-model.md §1.6-1.8, §3 and docs/api-contract.md §7-8 exactly —
 * field names/enum wire-values must stay in sync with those documents.
 */

export type PlanStatus = "verified" | "running" | "parked" | "failed";

export type Channel = "sms" | "whatsapp" | "email" | "call";

export type Priority = "low" | "normal" | "high" | "urgent";

export type GoalType = "monthly_recurring" | "one_time";

export type PaceStatus = "on_track" | "at_risk" | "achieved" | "missed";

export type NudgeStatus = "planned" | "included_in_export" | "withheld" | "sent" | "send_failed";

export type WithheldReason =
  | "fatigue_cap"
  | "no_consent"
  | "quiet_hours"
  | "goal_already_achieved"
  | "operator_suppressed"
  | "missing_contact"
  | "not_focus_this_period"
  | "context_incomplete";

export type FeedbackScope =
  | "plan"
  | "goal"
  | "micro_entrepreneur"
  | "segment"
  | "global";

export type DirectiveType =
  | "channel_restriction"
  | "suppress_contact"
  | "priority_change"
  | "tone"
  | "other";

export type FeedbackStatus = "active" | "revoked" | "expired";

export interface SendWindow {
  earliest: string;
  latest: string;
  tz: string;
}

export interface Nudge {
  id: string;
  agent_plan_id: string;
  goal_id: string;
  goal_ref?: string;
  goal_title?: string;
  micro_entrepreneur_id: string;
  channel: Channel;
  what: string;
  why: string;
  why_progress_event_id?: string | null;
  cta: string;
  cta_link?: string | null;
  scheduled_for: string;
  send_window?: SendWindow | null;
  priority: Priority;
  language: string;
  status: NudgeStatus;
  withheld_reason?: WithheldReason | null;
  /** Real send outcome timestamp (migrations/0019) — set only once `status` is 'sent'/'send_failed'. */
  sent_at?: string | null;
  send_error?: string | null;
}

export interface AppliedFeedbackRef {
  id: string;
  scope: FeedbackScope;
  instruction: string;
  directive_type: DirectiveType;
}

/** Slim shape returned by GET /agent-plans (list/review-queue items). */
export interface AgentPlanSummary {
  id: string;
  business_id: string;
  business_name?: string;
  goal_id: string;
  goal_title?: string;
  goal_type?: GoalType;
  goal_target_value?: number;
  goal_progress_value?: number;
  goal_progress_pct?: number;
  goal_unit?: string;
  goal_pace_status?: PaceStatus;
  goal_period_label?: string;
  micro_entrepreneur_id: string;
  micro_entrepreneur_name?: string;
  micro_entrepreneur_ref?: string;
  micro_entrepreneur_tier?: string;
  micro_entrepreneur_region?: string;
  version: number;
  status: PlanStatus;
  planned_for: string;
  rationale: string;
  recommended_channel: Channel;
  nudge_count_in_window: number;
  is_new_since_review: boolean;
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
  acknowledged_version?: number | null;
  superseded_by?: string | null;
  last_planned_at: string;
  nudge_count: number;
  withheld_reason?: WithheldReason | null;
  // The plan itself can be 'running'/'verified' while its own Nudge was
  // withheld AFTER planning by the CSP-level focus layer — distinct from
  // withheld_reason above, which only ever fires for parked/failed plans.
  nudge_status?: NudgeStatus | null;
  nudge_withheld_reason?: WithheldReason | null;
  pending_guardrail_approval?: boolean;
  nudges?: Nudge[];
}

/** Full shape returned by GET /agent-plans/{id}. */
export interface AgentPlanDetail extends AgentPlanSummary {
  nudges: Nudge[];
  applied_feedback: AppliedFeedbackRef[];
}

export interface AgentFeedback {
  id: string;
  business_id: string;
  scope: FeedbackScope;
  agent_plan_id?: string | null;
  goal_id?: string | null;
  micro_entrepreneur_id?: string | null;
  segment_id?: string | null;
  instruction: string;
  directive_type: DirectiveType;
  effective_from: string;
  effective_until?: string | null;
  status: FeedbackStatus;
  applied_in_plan_ids: string[];
  created_by?: string;
  created_at?: string;
}

export type FeedbackDuration = "this_cycle_only" | "until_changed" | "until_date";

export interface SubmitFeedbackInput {
  business_id: string;
  scope: FeedbackScope;
  agent_plan_id?: string;
  goal_id?: string;
  micro_entrepreneur_id?: string;
  /** Wire field name per api-contract.md §8 (the response entity calls this segment_id). */
  segment_key?: string;
  instruction: string;
  directive_type: DirectiveType;
  effective_from: string;
  effective_until?: string | null;
}

export interface Job {
  id: string;
  type: "import_commit" | "agent_feedback_regeneration" | "export_generate";
  status: "queued" | "running" | "succeeded" | "failed" | "partially_succeeded";
  result?: unknown;
  error?: { code: string; message: string } | null;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
}

/** Discriminated union — POST /agent-feedback responds sync (plan/goal scope) or async (broader scope). */
export type SubmitFeedbackResult =
  | { kind: "sync"; feedback: AgentFeedback; regenerated_plan: AgentPlanDetail }
  | {
      kind: "async";
      feedback: AgentFeedback;
      job: { id: string; status: Job["status"]; affected_goal_count_estimate: number };
    };

export interface Page<T> {
  data: T[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    field_errors?: { field: string; reason: string }[];
  };
}

export class ApiError extends Error {
  code: string;
  status: number;
  fieldErrors?: { field: string; reason: string }[];

  constructor(status: number, body: ApiErrorBody) {
    super(body.error.message);
    this.name = "ApiError";
    this.status = status;
    this.code = body.error.code;
    this.fieldErrors = body.error.field_errors;
  }
}

export interface BusinessRef {
  id: string;
  external_ref: string;
  name: string;
}

/** Auth/scoping context this feature renders under (supplied by the host app shell). */
export interface PlansViewerContext {
  role: "operator" | "business_admin";
  /** For business_admin this is fixed to their own business and non-editable in the UI. */
  businessId?: string;
  businessName?: string;
  actorName: string;
}
