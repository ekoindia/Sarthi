import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  authChannel,
  fetchSession,
  getLastLoginEmail,
  installUnauthorizedInterceptor,
  login,
  logout,
} from '../auth';

// docs/specs/auth-api-contract.md — the frontend auth client's contract with the
// three session endpoints, plus the authChannel pub/sub that drives
// useShellSession (session.ts) and the global 401 interceptor (main.tsx).

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

describe('login()', () => {
  it('200 -> ok:true, remembers the email, and emits "login" with the actor', async () => {
    const actor = { role: 'business_admin', businessId: 'biz-1', userId: 'u-42' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { actor })));
    const onLogin = vi.fn();
    const off = authChannel.on('login', onLogin);

    const result = await login('admin@sample-business.example', 'pw');

    expect(result).toEqual({ ok: true, actor });
    expect(onLogin).toHaveBeenCalledWith(actor);
    expect(getLastLoginEmail()).toBe('admin@sample-business.example');
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ email: 'admin@sample-business.example', password: 'pw' }),
      }),
    );
    off();
  });

  it('401 -> ok:false invalid_credentials, does not emit "login"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(401, { error: { code: 'invalid_credentials', message: 'nope' } }),
      ),
    );
    const onLogin = vi.fn();
    const off = authChannel.on('login', onLogin);

    const result = await login('wrong@example.com', 'bad');

    expect(result).toEqual({
      ok: false,
      kind: 'invalid_credentials',
      message: 'Incorrect User ID or password.',
    });
    expect(onLogin).not.toHaveBeenCalled();
    off();
  });

  it('400 -> ok:false bad_request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(400, {})));
    const result = await login('', '');
    expect(result).toEqual({
      ok: false,
      kind: 'bad_request',
      message: 'Email and password are required.',
    });
  });

  it('network failure -> ok:false network, never logs the user in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await login('a@b.com', 'pw');
    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe('network');
  });
});

describe('logout()', () => {
  it('emits "loggedout" and clears the remembered email even if the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const onLoggedOut = vi.fn();
    const off = authChannel.on('loggedout', onLoggedOut);

    await logout();

    expect(onLoggedOut).toHaveBeenCalledTimes(1);
    expect(getLastLoginEmail()).toBeNull();
    off();
  });
});

describe('fetchSession()', () => {
  it('returns the actor on a valid session', async () => {
    const actor = { role: 'operator', businessId: null, userId: 'u-9' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { actor })));
    expect(await fetchSession()).toEqual(actor);
  });

  it('returns null when the response body is {actor:null}', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { actor: null })));
    expect(await fetchSession()).toBeNull();
  });

  it('returns null (never throws) on a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(fetchSession()).resolves.toBeNull();
  });
});

describe('installUnauthorizedInterceptor()', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('emits "unauthorized" on a 401 from a protected /api/v1/* route', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401, {}));
    installUnauthorizedInterceptor();
    const onUnauthorized = vi.fn();
    const off = authChannel.on('unauthorized', onUnauthorized);

    await fetch('/api/v1/goals');

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    off();
  });

  it('does not emit for a 401 from /login, /session, or /logout', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401, {}));
    installUnauthorizedInterceptor();
    const onUnauthorized = vi.fn();
    const off = authChannel.on('unauthorized', onUnauthorized);

    await fetch('/api/v1/login');
    await fetch('/api/v1/session');
    await fetch('/api/v1/logout');

    expect(onUnauthorized).not.toHaveBeenCalled();
    off();
  });

  it('does not emit for a non-401 response', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200, {}));
    installUnauthorizedInterceptor();
    const onUnauthorized = vi.fn();
    const off = authChannel.on('unauthorized', onUnauthorized);

    await fetch('/api/v1/goals');

    expect(onUnauthorized).not.toHaveBeenCalled();
    off();
  });
});
