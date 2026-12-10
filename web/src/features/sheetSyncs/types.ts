// Wire types for the Sheet Sync feature — mirrors the backend response
// shapes in repo/src/server/entities/sheetSyncs/{repository,controller}.js.
// Mounted at /api/v1/sheet-syncs.

export type Cadence = 'daily' | 'hourly' | 'manual';
export type ConditionOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq' | 'contains';
export type FieldTransformParser = 'inactivity_days_text' | 'passthrough';
export type GoalType = 'monthly_recurring' | 'one_time';
export type ProductKind = 'product' | 'activity';
export type Metric = 'txn_value' | 'txn_count' | 'earnings' | 'balance_amount' | 'doc_submitted' | 'training_completed' | 'custom';
export type Unit = 'inr' | 'count' | 'percent' | 'boolean' | 'days';

export interface FieldTransform {
  sourceField: string;
  as: string;
  parser: FieldTransformParser;
}

export interface GoogleSheetDataSource {
  type: 'google_sheet';
  spreadsheetId: string;
  range: string;
  secretKey: string;
  fieldTransforms?: FieldTransform[];
}

export interface SheetSyncCondition {
  field: string;
  op: ConditionOp;
  value: string | number;
}

export interface SheetSync {
  id: string;
  business_id: string;
  name: string;
  enabled: boolean;
  data_source: GoogleSheetDataSource;
  conditions: SheetSyncCondition[] | null;
  identity_field: string;
  full_name_field: string | null;
  phone_field: string | null;
  email_field: string | null;
  product_external_ref: string;
  product_name: string;
  product_kind: ProductKind;
  metric: Metric;
  unit: Unit;
  goal_type: GoalType;
  period: string | null;
  target_value: number | null;
  target_field: string | null;
  value_field: string;
  cadence: Cadence;
  time_of_day: string | null;
  last_run_started_at: number | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export interface SheetSyncInput {
  business_id?: string;
  name: string;
  enabled?: boolean;
  data_source: GoogleSheetDataSource;
  conditions?: SheetSyncCondition[] | null;
  identity_field: string;
  full_name_field?: string | null;
  phone_field?: string | null;
  email_field?: string | null;
  product_external_ref: string;
  product_name: string;
  product_kind?: ProductKind;
  metric: Metric;
  unit: Unit;
  goal_type?: GoalType;
  period?: string | null;
  target_value?: number | null;
  target_field?: string | null;
  value_field: string;
  cadence: Cadence;
  time_of_day?: string | null;
}

export interface SheetSyncRun {
  id: string;
  sheet_sync_id: string;
  business_id: string;
  trigger: 'scheduled' | 'manual';
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'failed';
  matched_count: number | null;
  created_me_count: number | null;
  updated_me_count: number | null;
  created_goal_count: number | null;
  recorded_count: number | null;
  error: string | null;
}

export interface SheetSyncRunDetail {
  id: string;
  sheet_sync_run_id: string;
  recipient_label: string | null;
  status: 'ok' | 'skipped' | 'failed';
  error: string | null;
  created_at: string;
}

export interface SheetSyncRunResult {
  run_id: string;
  status: 'completed' | 'failed';
  matched_count?: number;
  created_me_count?: number;
  updated_me_count?: number;
  created_goal_count?: number;
  recorded_count?: number;
  error?: string;
  details?: Array<{ recipient_label: string; status: string; error: string | null }>;
}
