// Wire types for the Jobs/Playbooks feature — mirrors the backend response
// shapes in repo/src/server/entities/jobs/{repository,controller}.js. Mounted
// at /api/v1/playbooks (see repo/src/server/entities/jobs/http.js for why the
// URL differs from the internal "Job" name).

export type DataSourceType = 'internal' | 'google_sheet';
export type InternalEntity = 'goal' | 'micro_entrepreneur';
export type ConditionOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq' | 'contains';
export type Channel = 'whatsapp' | 'sms' | 'email';
export type Cadence = 'daily' | 'hourly' | 'manual';

export interface InternalDataSource {
  type: 'internal';
  entity: InternalEntity;
}

export type FieldTransformParser = 'inactivity_days_text' | 'passthrough';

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

export type DataSource = InternalDataSource | GoogleSheetDataSource;

export interface JobGuardrails {
  identityField: string;
  cooldownDays?: number;
  maxNudges?: number;
}

export interface WhatsAppTemplate {
  id: string;
  business_id: string;
  name: string;
  template_id: string;
  variables: string[];
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export interface WhatsAppTemplateInput {
  business_id?: string;
  name: string;
  template_id: string;
  variables: string[];
}

export interface JobCondition {
  field: string;
  op: ConditionOp;
  value: string | number;
}

export interface JobChannelConfig {
  type: Channel;
  field: string;
  template: string;
}

export interface JobRecipient {
  label: string;
  channels: JobChannelConfig[];
}

export interface Job {
  id: string;
  business_id: string;
  name: string;
  enabled: boolean;
  data_source: DataSource;
  conditions: JobCondition[];
  recipients: JobRecipient[];
  cadence: Cadence;
  time_of_day: string | null;
  guardrails: JobGuardrails | null;
  last_run_started_at: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export interface JobInput {
  business_id?: string;
  name: string;
  enabled?: boolean;
  data_source: DataSource;
  conditions: JobCondition[];
  recipients: JobRecipient[];
  cadence: Cadence;
  time_of_day?: string | null;
  guardrails?: JobGuardrails | null;
}

export interface JobRun {
  id: string;
  job_id: string;
  business_id: string;
  trigger: 'scheduled' | 'manual';
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'failed';
  matched_count: number | null;
  error: string | null;
}

export type SkipReason = 'suppressed' | 'cooldown' | 'nudge_cap';

export interface JobRunAlert {
  id: string;
  job_run_id: string;
  recipient_label: string | null;
  channel: Channel;
  recipient: string;
  status: 'sent' | 'failed' | 'skipped';
  outbox_id: string | null;
  error: string | null;
  skip_reason: SkipReason | null;
  created_at: string;
}

export interface RunAlertOutcome {
  recipient_label: string;
  channel: Channel;
  recipient: string;
  status: 'sent' | 'failed' | 'skipped';
  error?: string | null;
  skip_reason?: SkipReason | null;
}

export interface RunResult {
  run_id: string;
  status: 'completed' | 'failed';
  matched_count?: number;
  alerts?: RunAlertOutcome[];
  error?: string;
}
