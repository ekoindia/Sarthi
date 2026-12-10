import {
  ChannelApiError,
  ChannelApiErrorBody,
  DataSourceCredentialStatus,
  SaveDataSourceCredentialInput,
  TestDataSourceCredentialResult,
} from '../types';
import { apiFetch as rawApiFetch, HttpError } from './http';

/**
 * Wire client for Settings → Data Sources (apps/server/src/dataSourceCredentials/http.js).
 * Reuses ChannelApiError's {field, reason} shape — this backend follows the
 * same entities/goals/jobs field-error convention as channelSettings, not the
 * LLM-settings {field, message} one.
 */

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await rawApiFetch<T>(path, init);
  } catch (err) {
    if (err instanceof HttpError) throw new ChannelApiError(err.status, err.body as ChannelApiErrorBody);
    throw err;
  }
}

export function listDataSourceCredentials(): Promise<{ data: DataSourceCredentialStatus[] }> {
  return apiFetch('/data-source-credentials');
}

export function saveDataSourceCredential(
  key: string,
  input: SaveDataSourceCredentialInput,
): Promise<{ key: string; label: string; configured: boolean; client_email: string }> {
  return apiFetch(`/data-source-credentials/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function deleteDataSourceCredential(key: string): Promise<{ ok: true }> {
  return apiFetch(`/data-source-credentials/${encodeURIComponent(key)}`, { method: 'DELETE' });
}

export function testDataSourceCredential(key: string, spreadsheetId: string, range?: string): Promise<TestDataSourceCredentialResult> {
  return apiFetch(`/data-source-credentials/${encodeURIComponent(key)}/test`, {
    method: 'POST',
    body: JSON.stringify({ spreadsheetId, range }),
  });
}
