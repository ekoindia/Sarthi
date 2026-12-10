/**
 * Wire client for the RM (Relationship Manager) portal —
 * GET /api/v1/rm/call-list, GET /api/v1/rm/revenue (src/server/entities/rmPortal).
 * Same `/api/v1` base + `credentials: include` session cookie convention as
 * every other feature client (the other feature clients).
 */

const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ?? '/api/v1';

export interface RmCallListEntry {
  nudge_id: string;
  micro_entrepreneur_id: string;
  external_ref: string | null;
  name: string;
  phone: string | null;
  tier: string | null;
  product: string | null;
  topic: string;
  message: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  channel: string;
  nudge_status: string;
  progress_value: number | null;
  target_value: number | null;
  commission_status: GrowthStatus | null;
  commission_growth_pct: number | null;
  declining_two_months: boolean;
}

export type GrowthStatus = 'grow' | 'stable' | 'degrow';

export interface RmCallListResponse {
  date: string;
  rm_name: string;
  call_count: number;
  calls: RmCallListEntry[];
}

export interface RmRevenueCsp {
  external_ref: string;
  name: string;
  commission_inr: number;
  expected_inr: number;
  growth_pct: number | null;
  status: GrowthStatus;
  declining_two_months: boolean;
  activity_status: GrowthStatus | null;
}

export interface RmCommission {
  month: string;
  revenue_inr: number;
  expected_inr: number;
  growth_pct: number | null;
  status: GrowthStatus;
  rank: number | null;
  rank_of: number;
  business_revenue_inr: number | null;
  business_growth_pct: number | null;
  target_progress_pct: number | null;
}

export interface RmActivity {
  month: string;
  provisional: boolean;
  transactions: number;
  expected: number;
  growth_pct: number | null;
  status: GrowthStatus;
  rank: number | null;
  rank_of: number;
}

export interface RmRevenueResponse {
  rm_name: string;
  csp_count: number;
  proportional_target_inr: number;
  business_monthly_target_inr: number;
  /** null until growth scoring has run — never an invented figure. */
  commission: RmCommission | null;
  activity: RmActivity | null;
  declining_csp_count: number;
  declining_two_months_count: number;
  rural_commission_eligible_count: number;
  csps: RmRevenueCsp[];
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
    signal,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { error?: { message?: string } })?.error?.message ?? `Request failed (HTTP ${res.status}).`;
    throw new Error(message);
  }
  return body as T;
}

export function fetchCallList(date?: string, signal?: AbortSignal): Promise<RmCallListResponse> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return getJson<RmCallListResponse>(`/rm/call-list${qs}`, signal);
}

export function fetchRevenue(signal?: AbortSignal): Promise<RmRevenueResponse> {
  return getJson<RmRevenueResponse>('/rm/revenue', signal);
}

export type CallStatus = 'open' | 'done' | 'promised' | 'unreachable';

/** What the RM sees beside a CSP: from TARA's own copy of the Calling Sheet and the RM's own marks. */
export interface RmCspCard {
  city: string | null;
  category: string | null;
  population: string | null;
  status: string | null;
  calls: { this_month: number; total: number; last: { date: string; status: string | null; owner: string | null; remarks: string | null } | null; marked_by_rm: number };
  reminder: { kind: 'follow_up' | 'retry' | 'spoke'; due: string | null; overdue: boolean; text: string } | null;
  slab: {
    last_month: { month: string; slab: string | null };
    this_month: { slab_now: string; target: string | null; counts: Record<string, number>; distance: { already: boolean; text: string; extra_total?: number } | null };
  };
  details: {
    month: string; login_days: number | null; transactions: number | null; matm_transactions: number | null; inactivity_days: number | null; last_login: string | null;
    total_balance: number | null; accounts: number | null; phone: string | null; branch: string | null; branch_email: string | null; ao: string | null;
    district_coordinator: string | null; priority: string | null; sheet_message: string | null; mATM: string | null; passbook_printer: string | null;
  };
}

export interface RmPlanCall {
  id: string;
  rank: number;
  external_ref: string;
  name: string;
  phone: string | null;
  priority: 'urgent' | 'high' | 'normal';
  daily_target_txns: number;
  daily_target_inr: number;
  potential_inr: number;
  reasons: string[];
  talk_points: string[];
  opening_line: string;
  status: CallStatus;
  note: string | null;
  card?: RmCspCard | null;
  /** What the Calling Sheet says about a call made today (refreshed every hour); null = no call recorded today */
  sheet_call?: { status: string | null; call_type: string | null; count: number | null; owner: string | null; remarks: string | null } | null;
}

export interface RmPlanTarget {
  monthly_target_inr: number;
  monthly_target_txns: number;
  mtd_txns: number;
  est_mtd_inr: number;
  daily_target_txns: number;
  daily_target_inr: number;
  working_days_in_month: number;
  working_days_left: number;
  csp_count: number;
  potential_inr: number;
}

export interface RmPlanResponse {
  rm_name: string;
  date: string;
  is_working_day: boolean;
  rest_reason: string | null;
  next_working_day: string | null;
  /** false until the daily run has produced this day's plan — nothing is invented. */
  generated: boolean;
  target: RmPlanTarget | null;
  summary: { total: number; done: number; called_in_sheet?: number };
  calls: RmPlanCall[];
  /** camps near other CSPs: held today (note the results tonight) and on the next working day (call the CSP today) */
  camps?: { today: RmCamp[]; tomorrow: RmCamp[] };
}

export type CampStatus = 'planned' | 'done' | 'skipped';
export interface RmCamp {
  id: string;
  external_ref: string;
  csp_name: string | null;
  phone: string | null;
  camp_date: string;
  place: string;
  near: string | null;
  km: number | null;
  standing: 'weak' | 'strong';
  push: string;
  status: CampStatus;
  accounts: number | null;
  enrolments: number | null;
  note: string | null;
  task: string;
}

export async function recordCamp(id: string, status: CampStatus, accounts?: number | null, enrolments?: number | null, note?: string): Promise<void> {
  const res = await fetch(`${API_BASE}/rm/camp`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status, accounts, enrolments, note }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: { message?: string } })?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  }
}

export function fetchPlan(date?: string, signal?: AbortSignal): Promise<RmPlanResponse> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return getJson<RmPlanResponse>(`/rm/plan${qs}`, signal);
}

export async function recordOutcome(id: string, status: CallStatus, note?: string): Promise<void> {
  const res = await fetch(`${API_BASE}/rm/plan/outcome`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status, note }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: { message?: string } })?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  }
}

export interface RmHistoryCall {
  id: string;
  external_ref: string;
  name: string;
  phone: string | null;
  priority: 'urgent' | 'high' | 'normal';
  status: CallStatus;
  note: string | null;
  reason: string | null;
}

export interface RmTally {
  total: number;
  handled: number;
  spoke: number;
  will_do: number;
  unreachable: number;
  not_marked: number;
}

export interface RmHistoryResponse {
  rm_name: string;
  month: RmTally & { label: string };
  days: Array<RmTally & { date: string; calls: RmHistoryCall[] }>;
}

export interface RmCspRow {
  external_ref: string;
  name: string;
  phone: string | null;
  earned_inr: number | null;
  usual_inr: number | null;
  earnings_status: GrowthStatus | null;
  declining_two_months: boolean;
  month_txns: number | null;
  expected_txns: number | null;
  pace_status: GrowthStatus | null;
  last_contact: { date: string; status: CallStatus; note: string | null } | null;
}

export interface RmCspsResponse {
  rm_name: string;
  commission_month: string | null;
  activity_month: string | null;
  csps: RmCspRow[];
}

export interface RmCspDetail {
  external_ref: string;
  name: string;
  phone: string | null;
  history: Array<{ date: string; status: CallStatus; note: string | null; priority: string; reason: string | null }>;
  card?: RmCspCard | null;
}

export const fetchHistory = (signal?: AbortSignal) => getJson<RmHistoryResponse>('/rm/history?days=30', signal);
export const fetchCsps = (signal?: AbortSignal) => getJson<RmCspsResponse>('/rm/csps', signal);
export const fetchCspDetail = (ref: string, signal?: AbortSignal) => getJson<RmCspDetail>(`/rm/csp?ref=${encodeURIComponent(ref)}`, signal);

export interface AskSection {
  heading: string;
  lines: string[];
}

export interface AskResponse {
  kind: 'csp' | 'which' | 'portfolio' | 'not_understood' | 'help';
  csp?: { name: string; external_ref: string };
  answer: AskSection[];
  suggestions?: string[];
  data_note?: string;
  /** The exact figures the answer was built from, so any number can be traced. */
  facts?: Record<string, unknown>;
}

export async function askQuestion(question: string, lastRef?: string | null): Promise<AskResponse> {
  const res = await fetch(`${API_BASE}/rm/ask`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, last_ref: lastRef ?? undefined }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: { message?: string } })?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  return body as AskResponse;
}
