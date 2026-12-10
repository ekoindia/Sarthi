/**
 * Shared fetch wrapper for the Settings feature's two sub-surfaces (LLM Provider,
 * Team). One `/api/v1`-relative client so both settingsApi.ts and usersApi.ts stay
 * on the same base-URL/credentials/error-parsing behavior. Callers translate the
 * thrown `HttpError` into their own typed error class (ApiError / TeamApiError).
 */

export const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ?? '/api/v1';

export class HttpError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, body: unknown) {
    super(`Request failed with status ${status}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const body = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new HttpError(res.status, body);
  }

  return body as T;
}
