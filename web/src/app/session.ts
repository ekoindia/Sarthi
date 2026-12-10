/**
 * The shell's ONE canonical session, plus pure adapters that reshape it into
 * each feature's expected prop shape (docs/frontend-composition.md §2).
 *
 * `useShellSession` fetches the real actor from `GET /api/v1/session` on mount
 * and reacts to a successful login, a sign-out, or a 401 observed elsewhere via
 * `authChannel` (docs/frontend-session-integration.md §1/§4). There is no
 * client-side default identity: a fetch error or `{actor:null}` resolves to the
 * `anon` state, never a hard-coded operator.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Session as EntitiesSession } from '../features/entities/types';
import type { Session as SettingsSession } from '../features/settings/types';
import type { PlansViewerContext, BusinessRef } from '../features/plans/types';
import { authChannel, fetchSession, getLastLoginEmail, type Actor } from './auth';

export type ShellRole = 'operator' | 'business_admin' | 'standard_user' | 'rm' | 'workspace_guest';

export interface ShellSession {
  role: ShellRole;
  /** Pinned business for a business_admin; null for an operator (all businesses). */
  businessId: string | null;
  businessName: string | null;
  userName: string;
  userId: string;
  mustChangePassword?: boolean;
}

export type ShellSessionState =
  | { status: 'bootstrapping' }
  | { status: 'anon' }
  | { status: 'authed'; session: ShellSession };

/** Actor (the authorization identity) -> ShellSession (adds the two display-only
 * fields the actor contract doesn't carry, docs/frontend-session-integration.md §6). */
export function mapActorToSession(actor: Actor, businesses: BusinessRef[] = []): ShellSession {
  const businessName = actor.businessId
    ? businesses.find((b) => b.id === actor.businessId)?.name ?? null
    : null;
  return {
    role: actor.role,
    businessId: actor.businessId,
    businessName,
    userName: getLastLoginEmail() ?? actor.userId.replace(/^guest:/, ''),
    userId: actor.userId,
    mustChangePassword: Boolean(actor.mustChangePassword),
  };
}

/** Single source of truth for who is acting: fetches the real session once on
 * mount, then follows login/logout/401 events. No client-side default. */
export function useShellSession(): ShellSessionState {
  const [actor, setActor] = useState<Actor | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetchSession().then((a) => {
      if (!cancelled) setActor(a);
    });
    const offLogin = authChannel.on('login', (a) => setActor(a));
    const offUnauthorized = authChannel.on('unauthorized', () => setActor(null));
    const offLoggedOut = authChannel.on('loggedout', () => setActor(null));
    return () => {
      cancelled = true;
      offLogin();
      offUnauthorized();
      offLoggedOut();
    };
  }, []);

  const session = useMemo(() => (actor ? mapActorToSession(actor) : undefined), [actor]);

  if (actor === undefined) return { status: 'bootstrapping' };
  if (actor === null) return { status: 'anon' };
  return { status: 'authed', session: session! };
}

/** entities SessionContext shape: { role, businessId, userName }. */
export function toEntitiesSession(s: ShellSession): EntitiesSession {
  return { role: s.role, businessId: s.businessId, userName: s.userName };
}

/** settings viewer shape: Partial<Session> = { role, userName, userId, businessName }. */
export function toSettingsViewer(s: ShellSession): Partial<SettingsSession> {
  return { role: s.role, userName: s.userName, userId: s.userId, businessName: s.businessName };
}

/** plans viewer shape: { role, businessId?, businessName?, actorName }. */
export function toPlansViewer(s: ShellSession): PlansViewerContext {
  return {
    role: s.role,
    businessId: s.businessId ?? undefined,
    businessName: s.businessName ?? undefined,
    actorName: s.userName,
  };
}
