import { apiFetch as rawApiFetch, HttpError } from './http';
import { TeamApiError, TeamApiErrorBody, type CreateUserInput, type TeamUser, type TeamUserStatus } from '../types';

/**
 * Wire client for the Team surface — the four already-live `/api/v1/users` routes
 * (docs/specs/api-authz-users.md §1). No new backend work: this module only calls them.
 * `business_id` is never sent on any of these requests — scope is always implicit
 * from the session cookie (docs/product/team-management-prd.md §4.1).
 */

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await rawApiFetch<T>(path, init);
  } catch (err) {
    if (err instanceof HttpError) throw new TeamApiError(err.status, err.body as TeamApiErrorBody);
    throw err;
  }
}

export function listUsers(): Promise<{ users: TeamUser[] }> {
  return apiFetch('/users');
}

export function createUser(input: CreateUserInput): Promise<{ user: TeamUser }> {
  return apiFetch('/users', { method: 'POST', body: JSON.stringify(input) });
}

export function setUserStatus(id: string, status: TeamUserStatus): Promise<{ user: TeamUser }> {
  return apiFetch(`/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
}
