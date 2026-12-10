/**
 * Domain types for the Segmented Platform Dashboard (PRD §6, functional-spec §7,
 * api-contract §9). Kept local to this feature — same rationale as
 * `entities/types.ts`: no `shared/` package exists yet in this repo, so field
 * names/enums are copied verbatim from the documented wire contract so a future
 * swap to a generated/shared client is a rename, not a redesign.
 */

import type { Channel, GoalType, PaceStatus } from '../entities/types';

export type PlanStatus = 'verified' | 'running' | 'parked' | 'failed';

export type ExportRunStatus = 'draft' | 'finalized' | 'handed_off' | 'failed';

export type SegmentVisibility = 'private' | 'business' | 'platform';

// ---------------------------------------------------------------------------
// 9.1 GET /dashboard/summary
// ---------------------------------------------------------------------------

export interface ChannelMix {
  sms: number;
  whatsapp: number;
  email: number;
  call: number;
}

export interface ExportStatusSummary {
  plan_date: string;
  status: ExportRunStatus;
  generated_at: string | null;
}

export interface DashboardSummary {
  as_of: string;
  entrepreneurs_nudged_count: number;
  coverage_pct: number;
  channel_mix: ChannelMix;
  plans_generated_count: number;
  plans_executed_count: number;
  plans_pending_ack_count: number;
  export_status: ExportStatusSummary | null;
  fatigue_pct: number;
  trust_signal_rate: number;
  // Additional platform-health rollups the summary tile row needs (functional-spec
  // §7.1) that are not fully spelled out in the api-contract's worked example but
  // are named explicitly in the same section — kept optional so the UI degrades
  // gracefully if the backend ships them incrementally.
  goals_in_progress_count?: number;
  goals_achieved_count?: number;
  goals_in_progress_by_type?: { monthly_recurring: number; one_time: number };
  goals_achieved_by_type?: { monthly_recurring: number; one_time: number };
  activity_completion_pct?: number;
}

// ---------------------------------------------------------------------------
// GET /dashboard/agent-activity — per-CSP agent counts + a messaging outcomes
// report. Sourced from `nudge` (business-scoped), not `outbox` (adapters.js's
// own audit table has no business_id at all). "Achievement after send" is
// each sent Nudge's Goal CURRENT pace_status — this schema keeps no
// historical progress snapshot at send time, so this is "where messaged CSPs
// stand now", not a rigorous before/after comparison (same honest limitation
// DashboardSummary's own trend data carries).
// ---------------------------------------------------------------------------

export interface AgentActivitySummary {
  messages_sent_total: number;
  messages_by_channel: Array<{ channel: Channel; count: number }>;
  csps_messaged: number;
  achievement_after_send: { achieved: number; on_track: number; at_risk: number; missed: number };
}

export interface CspAgentActivityRow {
  micro_entrepreneur_id: string;
  name: string;
  external_ref: string;
  active_agent_count: number;
  messages_sent_count: number;
  focus_goal_title: string | null;
  focus_reason: 'slab_unlock' | 'furthest_behind' | null;
  focus_pace_status: PaceStatus | null;
}

export interface AgentActivityResponse {
  as_of: string;
  summary: AgentActivitySummary;
  csps: CspAgentActivityRow[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

// ---------------------------------------------------------------------------
// GET /dashboard/agent-pipeline-overview + /dashboard/agent-pipeline-activity —
// the live "how are the agents actually doing right now" view. Every number in
// the overview is a CURRENT count (not a historical snapshot); the activity
// feed is a real chronological merge of what each agent stage actually wrote,
// so a stage that's silently failing (e.g. every Insights run erroring) shows
// up immediately instead of requiring a direct database query to notice.
// ---------------------------------------------------------------------------

export interface AgentPipelineOverview {
  as_of: string;
  goals_active: number;
  agents_changing_now: number;
  agents_checked_now: number;
  agents_working_window_seconds: number;
  supervisor_last_tick: { at: string; checked: number; staleCount: number; rotationCount: number; reconciled: number } | null;
  plans_by_status: Partial<Record<PlanStatus, number>>;
  plans_acknowledged: number;
  plans_auto_acknowledged: number;
  focus_plans_current: number;
  nudges_by_status: Partial<Record<'planned' | 'sent' | 'send_failed' | 'withheld' | 'included_in_export', number>>;
  insight_runs_by_status: Partial<Record<'applied' | 'no_recommendation' | 'failed', number>>;
  insights_last_run_at: string | null;
}

export interface AgentEffectivenessRow {
  /** Matches MessageLogSource / the message log's `source` filter — lets a row link straight to its own filtered message list. */
  agent: MessageLogSource;
  label: string;
  messages_sent: number;
  messages_failed: number;
  outcome_acted: number;
  /** Percent (0-100), rounded to 1 decimal — null when messages_sent is 0 (no meaningful rate, not a false 0%). */
  outcome_rate: number | null;
}

export interface AgentEffectivenessResponse {
  window_days: number;
  period: { from: string | null; to: string | null };
  plans_created: number;
  agents: AgentEffectivenessRow[];
}

export interface SchemeGap {
  product_activity_id: string;
  product_name: string;
  product_kind: 'product' | 'activity';
  goal_count: number;
  total_target: number;
  total_progress: number;
  shortfall_pct: number;
  missed_count: number;
  at_risk_count: number;
}

export interface OperationalPriority {
  severity: 'critical' | 'high' | 'medium' | 'low';
  area: 'scheme_gap' | 'structural' | 'agent_health';
  headline: string;
  detail: string;
  recommended_action: string;
  product_activity_id?: string;
  product_name?: string;
}

export interface TierHealth {
  tier: string;
  partner_count: number;
  goal_count: number;
  health_pct: number | null;
}

export interface RmHealth {
  rm_name: string;
  partner_count: number;
  goal_count: number;
  health_pct: number | null;
}

export interface OperationalHeadBrief {
  generated_at: string;
  scheme_gaps: SchemeGap[];
  structural_blockers: Record<string, number>;
  agent_effectiveness: AgentEffectivenessRow[];
  tier_breakdown: TierHealth[];
  rm_breakdown: RmHealth[];
  priorities: OperationalPriority[];
}

export interface AgentPipelineEvent {
  ts: string;
  agent: 'Per-Goal Planner' | 'Auto-Ack Agent' | 'Human reviewer' | 'CSP Focus Agent' | 'Nudge Sender' | 'Insights Agent';
  ok: boolean;
  text: string;
}

export interface AgentPipelineActivityResponse {
  as_of: string;
  events: AgentPipelineEvent[];
}

// The hive map's data — one cell per live agent instance, across every real
// agent type this app runs that has a genuine per-subject state (see
// src/server/dashboard/index.js#getAgentMap for the real table each type is
// read from). `state` is derived from that row's own real status/reason
// columns into a shared vocabulary — never fabricated.
export type AgentMapState = 'idle' | 'running' | 'queued' | 'waiting' | 'blocked' | 'paused' | 'failed';
export type AgentMapType = 'goal-planner' | 'csp-focus-agent' | 'nudge-sender' | 'insights-agent';

export interface AgentMapCell {
  id: string;
  agent_type: AgentMapType;
  state: AgentMapState;
  subject_label: string;
  product_name: string;
}

export interface AgentMapResponse {
  as_of: string;
  count: number;
  cells: AgentMapCell[];
}

// ---------------------------------------------------------------------------
// GET /dashboard/message-log(/:id) — "what message was sent to whom and
// when" — ACROSS every real system that sends one, not just ordinary Nudges:
// the ordinary nudge pipeline, SARA's scheme digest, Eric's rural commission
// email, and both of E.Y.E.S's real sends (the CSP check-in and the DC/RM
// escalation). `source`/`source_label` says which one produced a given row.
// `id` is "<source>:<real id>" — pass it straight back to
// getMessageLogDetail, which knows how to reconstruct each source's real
// content (exactly, for every source except the two documented as live
// re-derivations on the backend). The list gives a cheap preview per row;
// the detail endpoint returns the full content for one message.
// ---------------------------------------------------------------------------

export type MessageLogChannel = 'email' | 'whatsapp' | 'sms' | 'call';
export type MessageLogStatus = 'sent' | 'send_failed';
export type MessageLogSource = 'nudge' | 'scheme_digest' | 'rural_commission' | 'inactivity_checkin' | 'inactivity_escalation' | 'login_day_call' | 'workspace_invite';

export interface MessageLogRecipient {
  micro_entrepreneur_id: string | null;
  name: string | null;
  external_ref: string | null;
  email?: string | null;
  phone?: string | null;
}

export interface MessageLogRow {
  id: string;
  source: MessageLogSource;
  source_label: string;
  channel: MessageLogChannel;
  status: MessageLogStatus;
  to: string | null;
  recipient: MessageLogRecipient;
  // Only present for 'inactivity_escalation' — the CSP the escalation concerns
  // (the actual recipient is their DC/RM contact, in `recipient` above).
  about: MessageLogRecipient | null;
  subject: string | null;
  preview: string;
  sent_at: string | null;
  error: string | null;
}

export interface MessageLogResponse {
  data: MessageLogRow[];
  /** Present when the log was opened for one day: that day's real totals from the senders' reports. */
  summary?: { date: string; whatsapp: number; email: number; total: number; failed: number } | null;
  page: { limit: number; next_cursor: string | null; total_count: number };
}

// ---------------------------------------------------------------------------
// GET /dashboard/sara-digest-summary, GET /dashboard/sara-digest-log — SARA's
// real daily WhatsApp scheme-focus digest (jobs/focusDigest/runner.js),
// sourced from csp_focus_digest_action. No "Delivered"/"Seen-Read"/"Response"
// fields exist — this app has no inbound WhatsApp delivery-receipt webhook,
// so `action` (messaged / the two skip reasons / send_failed) is the honest
// ceiling of what's real here.
// ---------------------------------------------------------------------------

export type SaraDigestAction = 'messaged' | 'skipped_no_consent' | 'skipped_no_contact' | 'send_failed';

export interface SaraDigestSummary {
  date: string;
  dispatched: number;
  messaged: number;
  skipped: number;
  failed: number;
}

export interface SaraDigestRow {
  id: string;
  day_key: string;
  focus_product: string;
  action: SaraDigestAction;
  detail: string | null;
  variant_key: string | null;
  progress_value_at_send: number | null;
  recipient: { micro_entrepreneur_id: string; name: string | null; external_ref: string | null; phone: string | null };
  dispatched_at: string | null;
  // Best-effort, read live off the CSP's CURRENT focus plan (not the plan that was
  // actually in effect the day this row was sent) — null when there's no current
  // plan, or its considered list no longer has an entry for this focus_product.
  goal: { target_value: number; progress_value: number } | null;
}

export interface SaraDigestLogResponse {
  data: SaraDigestRow[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

// ---------------------------------------------------------------------------
// GET /dashboard/eric-commission-summary, GET /dashboard/eric-commission-log —
// "Eric" (Rural Commission Assurance, migrations/0028): real month-start /
// month-end nudges about the ₹2,000 rural commission, off csp_rural_commission_action.
// login_target/txn_target ARE the real goal for each row — no reconstruction needed.
// ---------------------------------------------------------------------------

export type EricCommissionAction = 'messaged' | 'skipped_no_consent' | 'skipped_no_contact' | 'send_failed';
export type EricCommissionPhase = 'month_start' | 'month_end';

export interface EricCommissionSummary {
  month: string;
  dispatched: number;
  messaged: number;
  skipped: number;
  failed: number;
  eligible: number;
}

export interface EricCommissionRow {
  id: string;
  month_key: string;
  phase: EricCommissionPhase;
  login_days: number;
  login_target: number;
  txn_count: number;
  txn_target: number;
  eligible: boolean;
  action: EricCommissionAction;
  detail: string | null;
  recipient: { micro_entrepreneur_id: string; name: string | null; external_ref: string | null; phone: string | null };
  dispatched_at: string | null;
}

export interface EricCommissionLogResponse {
  data: EricCommissionRow[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

// ---------------------------------------------------------------------------
// GET /dashboard/eyes-inactivity-summary, GET /dashboard/eyes-inactivity-log —
// "E.Y.E.S" (Inactivity Control, migrations/0027 + 0035): real daily checkpoint
// messages at 3/7/15/30/60/90 days inactive, off csp_inactivity_action.
// ---------------------------------------------------------------------------

export type EyesInactivityAction = 'messaged' | 'skipped_no_consent' | 'skipped_no_contact' | 'send_failed';

export interface EyesInactivitySummary {
  date: string;
  dispatched: number;
  messaged: number;
  skipped: number;
  failed: number;
  escalated: number;
}

export interface EyesInactivityRow {
  id: string;
  checkpoint_days: number;
  days_inactive: number;
  escalated: boolean;
  action: EyesInactivityAction;
  detail: string | null;
  recipient: { micro_entrepreneur_id: string; name: string | null; external_ref: string | null; phone: string | null };
  dispatched_at: string | null;
}

export interface EyesInactivityLogResponse {
  data: EyesInactivityRow[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

// ---------------------------------------------------------------------------
// GET /dashboard/csp-journey?micro_entrepreneur_id=... — the full step-by-step
// narrative of everything the agents did for ONE CSP, in order: Per-Goal
// Planner -> Human/Auto-Ack -> CSP Focus Agent -> Nudge Sender -> Insights
// Agent. Every `detail` string is the real stored rationale/error, never
// synthesized.
// ---------------------------------------------------------------------------

export interface CspJourneyStep {
  ts: string;
  actor: 'Per-Goal Planner' | 'Auto-Ack Agent' | 'Human reviewer' | 'CSP Focus Agent' | 'Nudge Sender' | 'Insights Agent' | 'RM Planner' | 'RM';
  title: string;
  detail: string;
  goal_id: string | null;
  meta: Record<string, unknown>;
}

export interface CspJourneyResponse {
  micro_entrepreneur: { id: string; name: string; external_ref: string };
  goals: Array<{ id: string; title: string; product_name: string | null; pace_status: string }>;
  hierarchy?: CspHierarchy;
  steps: CspJourneyStep[];
}

export interface CspHierarchyItem {
  name: string;
  state: 'ok' | 'none' | 'pending' | 'mismatch' | 'failed' | 'withheld' | 'unavailable';
  at: string | null;
  detail: string;
  facts: Record<string, unknown>;
}

export interface CspHierarchy {
  layers: Array<{ key: string; title: string; blurb: string; items: CspHierarchyItem[] }>;
  error?: string;
}

// ---------------------------------------------------------------------------
// GET /dashboard/insight-run/:id — the underlying facts behind one Insights
// Agent review, for a plain-English detail panel (not a raw-JSON dump).
// ---------------------------------------------------------------------------

export interface InsightRunEvaluation {
  product_name: string;
  severity: 'low' | 'medium' | 'high';
  assessment: string;
  recommendation: { directive_type: 'priority_change' | 'tone'; instruction: string } | null;
  applied: boolean;
  feedback_status: 'active' | 'revoked' | 'expired' | null;
  effective_until: string | null;
}

// ---------------------------------------------------------------------------
// GET /dashboard/insights-overview — "which CSP has been given which insight,
// by name" across the whole business, newest first.
// ---------------------------------------------------------------------------

export interface InsightsOverviewRow {
  id: string;
  micro_entrepreneur_id: string;
  micro_entrepreneur_name: string;
  external_ref: string;
  product_name: string;
  severity: 'low' | 'medium' | 'high';
  assessment: string;
  recommendation: { directive_type: 'priority_change' | 'tone'; instruction: string } | null;
  created_at: string;
}

export interface InsightsOverviewResponse {
  data: InsightsOverviewRow[];
  page: { limit: number; next_cursor: string | null; total_count: number };
}

export interface InsightRunDetail {
  run: { id: string; status: 'applied' | 'no_recommendation' | 'failed'; run_at: string; error: string | null };
  recipient: { name: string; external_ref: string } | null;
  evaluations: InsightRunEvaluation[];
}

export interface MessageLogDetail {
  id: string;
  source: MessageLogSource;
  source_label: string;
  channel: MessageLogChannel;
  status: MessageLogStatus;
  sent_at: string | null;
  error: string | null;
  recipient: { micro_entrepreneur_id: string | null; name: string | null; external_ref: string | null; email: string | null; phone: string | null } | null;
  // Only present for 'inactivity_escalation' — the CSP the escalation concerns.
  about?: { micro_entrepreneur_id: string; name: string; external_ref: string } | null;
  /** Real progress_event rows recorded for this partner within the outcome window after this message — "who grew how much", not just whether they did. Empty array (not missing) when nothing was recorded. */
  progress_since_sent: Array<{
    goal_id: string;
    goal_title: string | null;
    occurred_on: string;
    value: number;
    value_kind: 'delta' | 'absolute';
    unit: 'inr' | 'count' | 'percent' | 'boolean' | 'days';
  }>;
  content:
    | { subject: string; html: string; text: string; shape?: string }
    | { subject?: string | null; text: string; shape?: string | null; exact?: boolean }
    | { template_info: string; shape: string; template_name: string; voice_note_script?: string }
    | { text: string; variant?: string }
    | null;
  content_error?: string;
}

// ---------------------------------------------------------------------------
// 9.2 GET /dashboard/goals
// ---------------------------------------------------------------------------

export interface DashboardGoalRow {
  id: string;
  external_ref: string;
  title: string;
  goal_type: GoalType;
  metric: string;
  target_value: number;
  unit: string;
  progress_value: number;
  progress_pct: number;
  pace_status: PaceStatus;
  micro_entrepreneur: { id: string; full_name: string; external_ref: string; tier?: string | null };
  product_activity: { id: string; name: string; kind: 'product' | 'activity' };
}

// ---------------------------------------------------------------------------
// 9.3 GET /dashboard/plans (same item shape as GET /agent-plans, api-contract §7.1)
// ---------------------------------------------------------------------------

export interface AgentPlanSummary {
  id: string;
  business_id: string;
  goal_id: string;
  micro_entrepreneur_id: string;
  version: number;
  status: PlanStatus;
  planned_for: string;
  rationale: string;
  recommended_channel: Channel;
  nudge_count_in_window: number;
  is_new_since_review: boolean;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  acknowledged_version: number | null;
  superseded_by: string | null;
  last_planned_at: string;
  nudge_count: number;
}

export interface PlanStatusTotals {
  verified: number;
  running: number;
  parked: number;
  failed: number;
}

// ---------------------------------------------------------------------------
// 9.4 GET /dashboard/trends
// ---------------------------------------------------------------------------

export type TrendMetric = 'earnings_mom' | 'goal_achievement_rate' | 'activity_completion_rate';

export interface TrendPoint {
  period: string;
  goal_type?: GoalType;
  value: number;
  unit: 'percent' | 'inr' | 'count';
}

export interface TrendResponse {
  metric: TrendMetric;
  granularity: string;
  series: TrendPoint[];
}

// ---------------------------------------------------------------------------
// Shared filter vocabulary (functional-spec §7.2 / data-model §1.9)
// ---------------------------------------------------------------------------

export interface DashboardFilters {
  business_id?: string;
  business_ids?: string[];
  product_activity_id?: string;
  goal_type?: GoalType;
  pace_status?: PaceStatus;
  plan_status?: PlanStatus;
  channel?: Channel;
  tag?: string;
  tier?: string;
  geo_state?: string;
  period_from?: string;
  period_to?: string;
  segment_id?: string;
}

// ---------------------------------------------------------------------------
// 9.5 DashboardSegment (saved query, data-model §1.9)
// ---------------------------------------------------------------------------

export interface DashboardSegment {
  id: string;
  business_id: string | null;
  name: string;
  owner_id: string;
  visibility: SegmentVisibility;
  filter_business_ids?: string[] | null;
  filter_goal_types?: GoalType[] | null;
  filter_channels?: Channel[] | null;
  filter_pace_status?: PaceStatus[] | null;
  filter_plan_status?: PlanStatus[] | null;
  filter_tags?: string[] | null;
  filter_date_range?: { from: string; to: string } | null;
  sort?: string | null;
}

export interface DashboardSegmentInput {
  name: string;
  visibility: SegmentVisibility;
  filter_business_ids?: string[] | null;
  filter_goal_types?: GoalType[] | null;
  filter_channels?: Channel[] | null;
  filter_pace_status?: PaceStatus[] | null;
  filter_plan_status?: PlanStatus[] | null;
  filter_tags?: string[] | null;
  filter_date_range?: { from: string; to: string } | null;
}
