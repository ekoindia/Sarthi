/**
 * Thin, redirect-aware auth client: login/logout/session against the real
 * `/api/v1/{login,session,logout}` contract (docs/specs/auth-api-contract.md), plus a
 * tiny pub/sub (`authChannel`) so `useShellSession` (session.ts) can react to a
 * successful login, a sign-out, or a 401 observed elsewhere (main.tsx) without
 * this module holding any React state itself.
 */

export type Role = 'operator' | 'business_admin' | 'standard_user' | 'rm' | 'workspace_guest';

export interface Actor {
  role: Role;
  businessId: string | null;
  userId: string;
  /** a login made by an admin: its owner must choose their own password before anything else */
  mustChangePassword?: boolean;
}

const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ?? '/api/v1';

type AuthEvent = 'login' | 'unauthorized' | 'loggedout';
type Listener = (actor: Actor | null) => void;

class AuthChannel {
  private listeners = new Map<AuthEvent, Set<Listener>>();

  on(type: AuthEvent, listener: Listener): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  }

  emit(type: AuthEvent, actor: Actor | null = null): void {
    this.listeners.get(type)?.forEach((listener) => listener(actor));
  }
}

export const authChannel = new AuthChannel();

// Display-only: the actor contract carries no email/display name
// (auth-api-contract.md §4), so the email typed at login is remembered for the
// current tab and used as `userName` until the next full session refresh, when
// it falls back to `actor.userId` (frontend-session-integration.md §6).
let lastLoginEmail: string | null = null;
export function getLastLoginEmail(): string | null {
  return lastLoginEmail;
}

export type LoginOutcome =
  | { ok: true; actor: Actor }
  | { ok: false; kind: 'invalid_credentials' | 'bad_request' | 'network'; message: string };

export async function login(email: string, password: string): Promise<LoginOutcome> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return { ok: false, kind: 'network', message: 'Something went wrong, try again.' };
  }

  if (res.status === 200) {
    const body = await res.json();
    lastLoginEmail = email;
    authChannel.emit('login', body.actor);
    return { ok: true, actor: body.actor };
  }
  if (res.status === 401) {
    return { ok: false, kind: 'invalid_credentials', message: 'Incorrect User ID or password.' };
  }
  if (res.status === 400) {
    return { ok: false, kind: 'bad_request', message: 'Email and password are required.' };
  }
  return { ok: false, kind: 'network', message: 'Something went wrong, try again.' };
}

// Unconditionally resolves to "signed out" — logout is idempotent server-side
// (auth-api-contract.md §3), so even a network failure still drops local state.
export async function logout(): Promise<void> {
  try {
    await fetch(`${API_BASE}/logout`, { method: 'POST', credentials: 'include' });
  } catch {
    // stateless cookie session: nothing to roll back client-side on failure.
  }
  lastLoginEmail = null;
  authChannel.emit('loggedout');
}

// Never throws / never 401s per contract; a fetch error also resolves to `null`
// (no session) rather than propagating, so callers get a plain anon branch.
export async function fetchSession(): Promise<Actor | null> {
  try {
    const res = await fetch(`${API_BASE}/session`, { credentials: 'include' });
    if (!res.ok) return null;
    const body = await res.json();
    return body.actor ?? null;
  } catch {
    return null;
  }
}

// Called by the global 401 interceptor below when any protected `/api/v1/*`
// call reports the session is no longer valid.
/** The signed-in person sets their own password; on success the session is re-read so the app opens. */
export async function changePassword(current: string, next: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch(`${API_BASE}/password`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current, next }) });
    if (res.ok) {
      const actor = await fetchSession();
      if (actor) authChannel.emit('login', actor);
      return { ok: true };
    }
    const body = await res.json().catch(() => ({}));
    return { ok: false, message: body?.error?.message ?? 'Could not change the password.' };
  } catch {
    return { ok: false, message: 'Could not reach TARA. Try again.' };
  }
}

export function notifyUnauthorized(): void {
  authChannel.emit('unauthorized');
}

// Global 401 -> sign-out interceptor (docs/architecture/frontend-session-integration.md
// §4.2). It only *observes* `401`s on protected `/api/v1/*` calls and
// broadcasts on `authChannel`; it never swallows or rewrites the response, so
// every feature's own error handling is unaffected. `/login`, `/session`,
// `/logout` are excluded — a `401` there is expected/normal and must not
// bounce the user. Exported (not just run inline) so a test can invoke it
// deterministically against a fresh mocked `fetch`.
export function installUnauthorizedInterceptor(): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await realFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (
      res.status === 401 &&
      url.includes('/api/v1/') &&
      !/\/api\/v1\/(login|session|logout)\b/.test(url)
    ) {
      notifyUnauthorized();
    }
    return res;
  };
}

// Installed once as a module-load side effect rather than in `main.tsx` (this
// module is imported transitively before the app renders — via AppShell ->
// session -> auth — so "install before render" still holds without an edit
// to the entry file, which sits outside this track's scope).
const INTERCEPTOR_FLAG = '__gbaAuthFetchInterceptorInstalled__';
if (typeof window !== 'undefined' && !(window as unknown as Record<string, boolean>)[INTERCEPTOR_FLAG]) {
  (window as unknown as Record<string, boolean>)[INTERCEPTOR_FLAG] = true;
  installUnauthorizedInterceptor();
}
