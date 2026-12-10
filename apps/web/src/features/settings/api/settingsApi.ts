import { ApiError, ApiErrorBody, LlmSettings, ProviderId, SaveSelectionInput, TestProviderResult } from '../types';
import { apiFetch as rawApiFetch, HttpError } from './http';

/**
 * Wire client for the Settings → LLM Provider surface
 * (apps/server/src/settings/http.js, docs/architecture/llm-provider-architecture.md §6.3).
 */

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await rawApiFetch<T>(path, init);
  } catch (err) {
    if (err instanceof HttpError) throw new ApiError(err.status, err.body as ApiErrorBody);
    throw err;
  }
}

export function getLlmSettings(): Promise<LlmSettings> {
  return apiFetch<LlmSettings>('/settings/llm');
}

export function saveLlmSelection(input: SaveSelectionInput): Promise<{ ok: true } & LlmSettings> {
  return apiFetch('/settings/llm', { method: 'PUT', body: JSON.stringify(input) });
}

export function saveLlmKey(provider: ProviderId, apiKey: string): Promise<{ ok: true }> {
  return apiFetch('/settings/llm/key', { method: 'PUT', body: JSON.stringify({ provider, apiKey }) });
}

export function deleteLlmKey(provider: ProviderId): Promise<{ ok: true }> {
  return apiFetch('/settings/llm/key', { method: 'DELETE', body: JSON.stringify({ provider }) });
}

export function testLlmProvider(provider: ProviderId): Promise<TestProviderResult> {
  return apiFetch('/settings/llm/test', { method: 'POST', body: JSON.stringify({ provider }) });
}
