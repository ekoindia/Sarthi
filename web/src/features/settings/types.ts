/**
 * Types for the Settings → LLM Provider screen.
 * Mirrors src/server/settings/{repository,controller,providerCatalog,validation}.js
 * exactly — this is the same track's own backend, not a separate frozen contract,
 * but the wire shape must stay in sync with it regardless.
 * (docs/llm-provider-architecture.md §6.3.)
 */

export type ProviderId = 'anthropic' | 'openrouter' | 'claude_cli' | 'offline';

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  needsKey: boolean;
  needsModel: boolean;
  helpText: string;
  hasKey: boolean;
  configured: boolean;
  detail: string;
}

export interface LlmSettings {
  provider: ProviderId | null;
  openrouterModel: string | null;
  providers: ProviderStatus[];
  activeConfigured: boolean;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    field_errors?: FieldError[];
  };
}

export class ApiError extends Error {
  status: number;
  code: string;
  fieldErrors?: FieldError[];

  constructor(status: number, body: ApiErrorBody) {
    super(body?.error?.message || `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error?.code || 'unknown_error';
    this.fieldErrors = body?.error?.field_errors;
  }
}

export interface SaveSelectionInput {
  provider: ProviderId;
  openrouterModel?: string | null;
}

export interface TestProviderResult {
  provider: ProviderId;
  configured: boolean;
  detail: string;
}

export interface Session {
  role: 'operator' | 'business_admin' | 'standard_user';
  userName: string;
  userId: string;
  businessName: string | null;
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Error shape shared by the Settings pages whose backend follows the entities/goals/jobs {field, reason}
// field-error convention (Data Sources, Message Templates) — NOT the LLM-settings {field, message} convention
// above. (The name is historical: it was first written for the Channels screen, which no longer exists.)
// ---------------------------------------------------------------------------

export interface ChannelFieldError {
  field: string;
  reason: string;
}

export interface ChannelApiErrorBody {
  error: {
    code: string;
    message: string;
    field_errors?: ChannelFieldError[];
  };
}

export class ChannelApiError extends Error {
  status: number;
  code: string;
  fieldErrors?: ChannelFieldError[];

  constructor(status: number, body: ChannelApiErrorBody) {
    super(body?.error?.message || `Request failed with status ${status}`);
    this.name = 'ChannelApiError';
    this.status = status;
    this.code = body?.error?.code || 'unknown_error';
    this.fieldErrors = body?.error?.field_errors;
  }
}

// ---------------------------------------------------------------------------
// Data source credentials — what a Job's data_source.secretKey points at
// (today: a Google service-account JSON key). Mirrors
// src/server/dataSourceCredentials/{repository,controller}.js.
// ---------------------------------------------------------------------------

export interface DataSourceCredentialStatus {
  key: string;
  label: string;
  configured: boolean;
  updated_at: string | null;
}

export interface SaveDataSourceCredentialInput {
  label?: string;
  serviceAccountJson: string;
}

export interface TestDataSourceCredentialResult {
  ok: boolean;
  row_count?: number;
  sheet_titles?: string[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Team (Change B) — the four /api/v1/users endpoints this UI consumes.
// Mirrors src/server/entities/users/adminController.js#serializeUser exactly:
// no name field exists server-side, no last-login tracking — only these six.
// ---------------------------------------------------------------------------

export type TeamUserRole = 'operator' | 'business_admin' | 'standard_user';
export type TeamUserStatus = 'active' | 'deactivated';

export interface TeamUser {
  id: string;
  business_id: string;
  role: TeamUserRole;
  email: string;
  status: TeamUserStatus;
  created_at: number;
  updated_at: number;
}

/** role is server-allowlisted to these two — 'operator' is never offered (docs/api-authz-users.md §3 Guard 1). */
export interface CreateUserInput {
  email: string;
  role: 'business_admin' | 'standard_user';
  password: string;
}

/** Wire shape of a field error as the users-admin API actually sends it (docs/api-contract.md §0). */
export interface TeamFieldError {
  field: string;
  reason: string;
}

export interface TeamApiErrorBody {
  error: {
    code: string;
    message: string;
    field_errors?: TeamFieldError[];
  };
}

export class TeamApiError extends Error {
  status: number;
  code: string;
  fieldErrors?: TeamFieldError[];

  constructor(status: number, body: TeamApiErrorBody) {
    super(body?.error?.message || `Request failed with status ${status}`);
    this.name = 'TeamApiError';
    this.status = status;
    this.code = body?.error?.code || 'unknown_error';
    this.fieldErrors = body?.error?.field_errors;
  }
}
