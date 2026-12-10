import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import {
  mapActorToSession,
  toEntitiesSession,
  toPlansViewer,
  toSettingsViewer,
  useShellSession,
  type ShellSession,
} from '../session';
import { authChannel } from '../auth';

// docs/architecture/frontend-composition.md §2 — the three pure adapters that reshape the
// canonical session into each feature's expected prop shape (unchanged by the
// auth rework). docs/architecture/frontend-session-integration.md §1/§8 — the stateful
// session hook: no client-side default identity, ever.

function Probe() {
  const state = useShellSession();
  return <div data-testid="probe">{JSON.stringify(state)}</div>;
}

describe('useShellSession — real session, no default identity', () => {
  it('resolves to authed with the mapped session when /session returns an actor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          actor: { role: 'business_admin', businessId: 'biz-1', userId: 'u-42' },
        }),
      }),
    );

    render(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toContain('authed');
    });
    const state = JSON.parse(screen.getByTestId('probe').textContent!);
    expect(state.session.role).toBe('business_admin');
    expect(state.session.businessId).toBe('biz-1');
  });

  it('resolves to anon (never a hard-coded operator) when /session returns {actor:null}', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ actor: null }) }),
    );

    render(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toContain('anon');
    });
  });

  it('resolves to anon (never a hard-coded operator) on a fetch error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    render(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toContain('anon');
    });
  });

  it('flips to anon when the auth channel reports "unauthorized" or "loggedout"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ actor: { role: 'operator', businessId: null, userId: 'u-9' } }),
      }),
    );

    render(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toContain('authed');
    });

    authChannel.emit('unauthorized');
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toContain('anon');
    });
  });
});

describe('session adapters — shape per feature (docs/architecture/frontend-composition.md §2)', () => {
  const operator: ShellSession = {
    role: 'operator',
    businessId: null,
    businessName: null,
    userName: 'Platform Operator',
    userId: 'u-9',
  };

  const businessAdmin: ShellSession = {
    role: 'business_admin',
    businessId: 'biz-42',
    businessName: 'Eko Trading',
    userName: 'Priya',
    userId: 'u-42',
  };

  it('toEntitiesSession maps to {role,businessId,userName}', () => {
    expect(toEntitiesSession(operator)).toEqual({
      role: 'operator',
      businessId: null,
      userName: 'Platform Operator',
    });
    expect(toEntitiesSession(businessAdmin)).toEqual({
      role: 'business_admin',
      businessId: 'biz-42',
      userName: 'Priya',
    });
  });

  it('toSettingsViewer maps to Partial<Session> = {role,userName,userId,businessName} (Change B needs businessName/userId for Team)', () => {
    expect(toSettingsViewer(operator)).toEqual({
      role: 'operator',
      userName: 'Platform Operator',
      userId: 'u-9',
      businessName: null,
    });
    expect(toSettingsViewer(businessAdmin)).toEqual({
      role: 'business_admin',
      userName: 'Priya',
      userId: 'u-42',
      businessName: 'Eko Trading',
    });
  });

  it('toPlansViewer maps to {role,businessId?,businessName?,actorName} and null -> undefined', () => {
    expect(toPlansViewer(operator)).toEqual({
      role: 'operator',
      businessId: undefined,
      businessName: undefined,
      actorName: 'Platform Operator',
    });
    expect(toPlansViewer(businessAdmin)).toEqual({
      role: 'business_admin',
      businessId: 'biz-42',
      businessName: 'Eko Trading',
      actorName: 'Priya',
    });
  });
});

describe('mapActorToSession', () => {
  it('resolves businessName from the given business list; null for an operator', () => {
    const businesses = [{ id: 'biz-1', external_ref: 'TRADING', name: 'Eko Trading' }];
    expect(
      mapActorToSession({ role: 'business_admin', businessId: 'biz-1', userId: 'u-1' }, businesses),
    ).toMatchObject({ businessName: 'Eko Trading' });
    expect(
      mapActorToSession({ role: 'operator', businessId: null, userId: 'u-2' }, businesses),
    ).toMatchObject({ businessName: null });
  });
});
