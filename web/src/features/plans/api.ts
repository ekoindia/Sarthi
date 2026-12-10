import {
  AgentFeedback,
  AgentPlanDetail,
  AgentPlanSummary,
  ApiError,
  ApiErrorBody,
  Channel,
  DirectiveType,
  FeedbackScope,
  FeedbackStatus,
  Job,
  Page,
  PlanStatus,
  SubmitFeedbackInput,
  SubmitFeedbackResult,
} from "./types";

/**
 * Wire client for the Agent Plans / Agent Feedback surface of the API,
 * per docs/api-contract.md §0 (conventions), §7 (Agent Plans), §8 (Agent Feedback).
 */

const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ??
  "/api/v1";

function buildQuery(params: Record<string, unknown>): string {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      usp.set(key, value.join(","));
    } else {
      usp.set(key, String(value));
    }
  }
  const qs = usp.toString();
  return qs ? `?${qs}` : "";
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const body = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new ApiError(res.status, body as ApiErrorBody);
  }

  return body as T;
}

export interface AgentPlanListParams {
  businessId?: string;
  businessIds?: string[] | "all";
  microEntrepreneurId?: string;
  goalId?: string;
  status?: PlanStatus[];
  channel?: Channel;
  isNewSinceReview?: boolean;
  acknowledged?: boolean;
  pendingGuardrailApproval?: boolean;
  plannedForFrom?: string;
  plannedForTo?: string;
  tag?: string;
  tier?: string;
  geoState?: string;
  current?: boolean;
  sort?: "-planned_for" | "priority" | "-is_new_since_review";
  expandNudges?: boolean;
  limit?: number;
  cursor?: string | null;
}

export function listAgentPlans(params: AgentPlanListParams): Promise<Page<AgentPlanSummary>> {
  const businessIdsParam =
    params.businessIds === "all" ? "all" : params.businessIds?.join(",");
  const qs = buildQuery({
    business_id: params.businessId,
    business_ids: businessIdsParam,
    micro_entrepreneur_id: params.microEntrepreneurId,
    goal_id: params.goalId,
    status: params.status,
    channel: params.channel,
    is_new_since_review: params.isNewSinceReview,
    acknowledged: params.acknowledged,
    pending_guardrail_approval: params.pendingGuardrailApproval,
    planned_for_from: params.plannedForFrom,
    planned_for_to: params.plannedForTo,
    tag: params.tag,
    tier: params.tier,
    geo_state: params.geoState,
    current: params.current ?? true,
    sort: params.sort,
    expand: params.expandNudges ? "nudges" : undefined,
    limit: params.limit ?? 50,
    cursor: params.cursor ?? undefined,
  });
  return apiFetch<Page<AgentPlanSummary>>(`/agent-plans${qs}`);
}

export function getAgentPlan(id: string, version?: number): Promise<AgentPlanDetail> {
  const qs = buildQuery({ version });
  return apiFetch<AgentPlanDetail>(`/agent-plans/${id}${qs}`);
}

export function getAgentPlanVersions(
  id: string,
  params: { limit?: number; cursor?: string | null } = {}
): Promise<Page<AgentPlanSummary>> {
  const qs = buildQuery({ limit: params.limit ?? 20, cursor: params.cursor ?? undefined });
  return apiFetch<Page<AgentPlanSummary>>(`/agent-plans/${id}/versions${qs}`);
}

export function acknowledgePlan(id: string): Promise<AgentPlanDetail> {
  return apiFetch<AgentPlanDetail>(`/agent-plans/${id}/acknowledge`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function approveGuardrail(id: string, note?: string): Promise<AgentPlanDetail> {
  return apiFetch<AgentPlanDetail>(`/agent-plans/${id}/guardrail-approval`, {
    method: "POST",
    body: JSON.stringify({ note }),
  });
}

export interface AgentFeedbackListParams {
  businessId?: string;
  businessIds?: string[] | "all";
  scope?: FeedbackScope;
  status?: FeedbackStatus;
  goalId?: string;
  agentPlanId?: string;
  microEntrepreneurId?: string;
  directiveType?: DirectiveType;
  limit?: number;
  cursor?: string | null;
}

export function listAgentFeedback(
  params: AgentFeedbackListParams
): Promise<Page<AgentFeedback>> {
  const businessIdsParam =
    params.businessIds === "all" ? "all" : params.businessIds?.join(",");
  const qs = buildQuery({
    business_id: params.businessId,
    business_ids: businessIdsParam,
    scope: params.scope,
    status: params.status,
    goal_id: params.goalId,
    agent_plan_id: params.agentPlanId,
    micro_entrepreneur_id: params.microEntrepreneurId,
    directive_type: params.directiveType,
    limit: params.limit ?? 50,
    cursor: params.cursor ?? undefined,
  });
  return apiFetch<Page<AgentFeedback>>(`/agent-feedback${qs}`);
}

export async function submitAgentFeedback(
  input: SubmitFeedbackInput
): Promise<SubmitFeedbackResult> {
  const res = await fetch(`${API_BASE}/agent-feedback`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body as ApiErrorBody);

  if (res.status === 202) {
    return {
      kind: "async",
      feedback: body.feedback,
      job: body.regeneration_job,
    };
  }
  return { kind: "sync", feedback: body.feedback, regenerated_plan: body.regenerated_plan };
}

export function revokeAgentFeedback(id: string): Promise<{ feedback: AgentFeedback }> {
  return apiFetch<{ feedback: AgentFeedback }>(`/agent-feedback/${id}/revoke`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function getJob(jobId: string): Promise<Job> {
  return apiFetch<Job>(`/jobs/${jobId}`);
}

export interface WhatsAppExportResult {
  downloaded: boolean;
  exportedCount: number;
  skippedCount: number;
  message?: string;
}

/**
 * Downloads today's (or a named date's) planned, acknowledged WhatsApp
 * Nudges as an .xlsx (Name / Phone Number / Message), for the operator's
 * own external WhatsApp sending platform. The server claims each exported
 * Nudge so TARA's own internal sender never also sends it — see
 * src/server/agent/whatsappExport.js. When nothing is exportable, the
 * server returns a small JSON body instead of a file; that case is
 * surfaced via `message` rather than downloading an empty sheet.
 */
export async function exportWhatsAppNudges(
  businessId: string,
  date?: string
): Promise<WhatsAppExportResult> {
  const qs = buildQuery({ businessId, date });
  const res = await fetch(`${API_BASE}/agent/whatsapp-export${qs}`, {
    credentials: "include",
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body as ApiErrorBody);
  }

  const contentType = res.headers.get("Content-Type") || "";
  if (contentType.includes("application/json")) {
    const body = await res.json();
    return {
      downloaded: false,
      exportedCount: body.exported ?? 0,
      skippedCount: body.skipped ?? 0,
      message: body.message,
    };
  }

  const exportedCount = Number(res.headers.get("X-Exported-Count") || 0);
  const skippedCount = Number(res.headers.get("X-Skipped-Count") || 0);
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? match[1] : "whatsapp-nudges.xlsx";

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return { downloaded: true, exportedCount, skippedCount };
}

export { ApiError };
