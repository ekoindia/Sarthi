/**
 * Domain types for the Entity-management surface.
 *
 * Mirrors the logical model in docs/data-model.md §1 and the wire shapes in
 * docs/api-contract.md. Kept local to this feature (no `shared/` package exists
 * yet in this repo) so this UI can be developed and reviewed independently;
 * fields/enums are named identically to the documented contract so swapping in
 * a generated/shared client later is a rename, not a redesign.
 */

// ---------------------------------------------------------------------------
// Enums (docs/data-model.md §3 — lowercase snake_case wire values)
// ---------------------------------------------------------------------------

export type BusinessStatus = 'active' | 'suspended' | 'archived';
export type MEStatus = 'active' | 'inactive' | 'suspended';
export type ProductKind = 'product' | 'activity';
export type GoalType = 'monthly_recurring' | 'one_time';
export type GoalStatus = 'draft' | 'active' | 'achieved' | 'missed' | 'paused' | 'cancelled';
export type PaceStatus = 'on_track' | 'at_risk' | 'achieved' | 'missed';
export type Direction = 'increase' | 'decrease' | 'maintain';
export type Cadence = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'one_time';
export type Metric =
  | 'txn_value'
  | 'txn_count'
  | 'earnings'
  | 'balance_amount'
  | 'doc_submitted'
  | 'training_completed'
  | 'custom';
export type Unit = 'inr' | 'count' | 'percent' | 'boolean' | 'days';
export type ValueKind = 'delta' | 'absolute';
export type EventSource = 'manual' | 'bulk_upload' | 'system_feed';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type Channel = 'sms' | 'whatsapp' | 'email' | 'call';

export const CHANNELS: Channel[] = ['sms', 'whatsapp', 'email', 'call'];

// ---------------------------------------------------------------------------
// Audit fields, present on every entity (docs/data-model.md §0)
// ---------------------------------------------------------------------------

export interface AuditFields {
  created_at: string;
  created_by: string | null;
  updated_at: string;
  updated_by: string | null;
  deleted_at?: string | null;
}

// ---------------------------------------------------------------------------
// 1.1 Business
// ---------------------------------------------------------------------------

export interface Business extends AuditFields {
  id: string;
  external_ref: string;
  name: string;
  status: BusinessStatus;
  default_currency: string;
  default_timezone: string;
  default_locale?: string | null;
  contact_email?: string | null;
  notes?: string | null;
  nudge_frequency_cap?: number | null;
  default_channels_allowed: Channel[];
}

export interface BusinessInput {
  external_ref: string;
  name: string;
  status?: BusinessStatus;
  default_currency?: string;
  default_timezone: string;
  default_locale?: string | null;
  contact_email?: string | null;
  notes?: string | null;
  nudge_frequency_cap?: number | null;
  default_channels_allowed: Channel[];
}

// ---------------------------------------------------------------------------
// 1.2 MicroEntrepreneur
// ---------------------------------------------------------------------------

export interface QuietHours {
  start: string; // "HH:mm"
  end: string; // "HH:mm"
  tz: string;
}

export interface MicroEntrepreneur extends AuditFields {
  id: string;
  business_id: string;
  external_ref: string;
  full_name: string;
  phone_e164?: string | null;
  email?: string | null;
  whatsapp_opt_in: boolean;
  sms_opt_in: boolean;
  email_opt_in: boolean;
  call_opt_in: boolean;
  preferred_channel?: Channel | null;
  preferred_language?: string | null;
  status: MEStatus;
  tenure_start?: string | null;
  geo_state?: string | null;
  geo_city?: string | null;
  tier?: string | null;
  // Background context the agent grounds plans in (the `achievement_state` completeness
  // field). An explicit "none yet" counts as recorded — it says we checked.
  latest_achievement_summary?: string | null;
  latest_achievement_at?: string | null;
  awards?: string | null;
  tags: string[];
  quiet_hours?: QuietHours | null;
  active_goal_count?: number;
}

export interface MicroEntrepreneurInput {
  business_id?: string; // implicit for a Business Admin session
  external_ref: string;
  full_name: string;
  phone_e164?: string | null;
  email?: string | null;
  whatsapp_opt_in?: boolean;
  sms_opt_in?: boolean;
  email_opt_in?: boolean;
  call_opt_in?: boolean;
  preferred_channel?: Channel | null;
  preferred_language?: string | null;
  status?: MEStatus;
  tenure_start?: string | null;
  geo_state?: string | null;
  geo_city?: string | null;
  tier?: string | null;
  latest_achievement_summary?: string | null;
  latest_achievement_at?: string | null;
  awards?: string | null;
  tags?: string[];
}

// ---------------------------------------------------------------------------
// 1.3 ProductActivity
// ---------------------------------------------------------------------------

export interface ProductActivity extends AuditFields {
  id: string;
  business_id: string;
  external_ref: string;
  name: string;
  kind: ProductKind;
  default_metric: Metric;
  default_unit: Unit;
  unit_of_sale?: string | null;
  description?: string | null;
  is_active: boolean;
  active_goal_count?: number;
}

export interface ProductActivityInput {
  business_id?: string;
  external_ref: string;
  name: string;
  kind: ProductKind;
  default_metric: Metric;
  default_unit: Unit;
  unit_of_sale?: string | null;
  description?: string | null;
  is_active?: boolean;
}

// ---------------------------------------------------------------------------
// 1.4 Goal
// ---------------------------------------------------------------------------

export type BaselineMode = 'absolute' | 'growth_pct';

export interface Goal extends AuditFields {
  id: string;
  business_id: string;
  external_ref: string;
  micro_entrepreneur_id: string;
  product_activity_id: string;
  title: string;
  goal_type: GoalType;
  metric: Metric;
  target_value: number;
  unit: Unit;
  baseline_value?: number | null;
  baseline_as_of?: string | null;
  baseline_mode?: BaselineMode | null;
  growth_pct?: number | null;
  direction: Direction;
  period?: Cadence | null;
  period_anchor_day?: number | null;
  recurs_until?: string | null;
  due_date?: string | null;
  starts_on: string;
  status: GoalStatus;
  priority?: Priority | null;
  notes?: string | null;
  // Derived / read-only rollup fields (never accepted on write)
  current_period_start?: string | null;
  current_period_end?: string | null;
  progress_value?: number;
  progress_pct?: number;
  pace_status?: PaceStatus;
  progress_updated_at?: string | null;
  // Set when this partner has 2+ active Goals: true on the one Goal the CSP
  // focus layer (agent/focusPlanner.js) picked to actually message about
  // this cycle, false on every sibling (its Nudge is withheld), null when
  // the focus layer doesn't apply (partner has only this one Goal).
  is_focus_goal?: boolean | null;
  focus_reason?: 'slab_unlock' | 'furthest_behind' | null;
}

export interface GoalInput {
  business_id?: string;
  external_ref?: string;
  micro_entrepreneur_id?: string;
  micro_entrepreneur_ref?: string;
  product_activity_id?: string;
  product_activity_ref?: string;
  title: string;
  goal_type: GoalType;
  metric: Metric;
  target_value: number;
  unit: Unit;
  baseline_value?: number | null;
  baseline_as_of?: string | null;
  baseline_mode?: BaselineMode | null;
  growth_pct?: number | null;
  direction?: Direction;
  period?: Cadence | null;
  period_anchor_day?: number | null;
  recurs_until?: string | null;
  due_date?: string | null;
  starts_on?: string;
  priority?: Priority | null;
  status?: GoalStatus;
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// 1.5 ProgressEvent / Achievement
// ---------------------------------------------------------------------------

export interface Achievement extends AuditFields {
  id: string;
  business_id: string;
  external_ref?: string | null;
  goal_id: string;
  goal_title?: string | null;
  product_name?: string | null;
  micro_entrepreneur_id: string;
  micro_entrepreneur_name?: string | null;
  occurred_on: string;
  recorded_at: string;
  value: number;
  value_kind: ValueKind;
  unit: Unit;
  period_key: string;
  source: EventSource;
  note?: string | null;
}

export interface AchievementInput {
  business_id?: string;
  external_ref?: string | null;
  goal_id?: string;
  goal_ref?: string;
  occurred_on: string;
  value: number;
  value_kind?: ValueKind;
  unit?: Unit;
  note?: string | null;
}

export interface AchievementCorrectionInput {
  value: number;
  reason: string;
}

// GET /achievements/summary — real product-wise / CSP-wise rollups off the
// current real Goal roster (target_value/progress_value), not a separate
// cached copy.
export interface AchievementProductSummary {
  product_activity_id: string;
  product_name: string;
  product_ref: string;
  kind: 'product' | 'activity';
  csp_count: number;
  goal_count: number;
  achieved_count: number;
  total_progress: number;
  total_target: number;
  pct: number;
}

export interface AchievementCspSummary {
  micro_entrepreneur_id: string;
  full_name: string;
  csp_code: string | null;
  tier: string | null;
  goal_count: number;
  achieved_count: number;
  avg_progress_pct: number;
}

export interface AchievementsSummary {
  totals: { csp_count: number; goal_count: number; achieved_count: number };
  by_product: AchievementProductSummary[];
  by_csp: AchievementCspSummary[];
}

// GET /achievements/summary/{productActivityId} — which CSPs did this one
// product, and how much (the drill-down behind clicking a product card).
export interface AchievementProductCsp {
  micro_entrepreneur_id: string;
  full_name: string;
  csp_code: string | null;
  tier: string | null;
  goal_count: number;
  achieved_count: number;
  progress_value: number;
  target_value: number;
  pct: number;
}

// ---------------------------------------------------------------------------
// Bulk-upload / import-batch mechanics (docs/api-contract.md §6)
// ---------------------------------------------------------------------------

export type ImportEntityType =
  | 'business'
  | 'micro_entrepreneur'
  | 'product_activity'
  | 'goal'
  | 'achievement';

export type ImportBatchStatus =
  | 'validating'
  | 'ready_to_commit'
  | 'committing'
  | 'committed'
  | 'committed_partial';

export interface ImportBatch {
  id: string;
  entity_type: ImportEntityType;
  status: ImportBatchStatus;
  file_name: string;
  total_rows: number;
  valid_rows?: number;
  failed_rows?: number;
  uploaded_by?: string;
  uploaded_at?: string;
  committed_at?: string | null;
}

export type ImportRowStatus = 'pending' | 'valid' | 'invalid' | 'committed';

export interface ImportRowDiff {
  [field: string]: { old: unknown; new: unknown };
}

export interface ImportRow {
  row_number: number;
  row_status: ImportRowStatus;
  error_reason: string | null;
  warning_reason?: string | null;
  raw_row: Record<string, string>;
  diff_preview: ImportRowDiff | null;
}

export interface ImportCommitResult {
  committed: number;
  failed_during_commit: number;
  batch_status: ImportBatchStatus;
}

// ---------------------------------------------------------------------------
// Paging / list envelope (docs/api-contract.md §0.4)
// ---------------------------------------------------------------------------

export interface Page {
  limit: number;
  next_cursor: string | null;
  total_count: number;
}

export interface ListResponse<T> {
  data: T[];
  page: Page;
}

export interface ApiFieldError {
  field: string;
  reason: string;
}

export interface ApiError {
  code: string;
  message: string;
  field_errors?: ApiFieldError[];
}

// ---------------------------------------------------------------------------
// Session (S1 — authenticated role + tenant pin). No auth exists yet in this
// worktree; this is the minimal seam the entities/dashboard UI reads so it
// already behaves correctly (scoping, hidden Operator-only actions) once a
// real session provider is wired in by whichever track owns auth.
// ---------------------------------------------------------------------------

export type PlatformRole = 'operator' | 'business_admin';

export interface Session {
  role: PlatformRole;
  /** Pinned business for a business_admin session; undefined/null for an operator. */
  businessId: string | null;
  userName: string;
}
