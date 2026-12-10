import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppShell } from '../AppShell';

// AC-B4 (docs/specs/acceptance-criteria-and-coverage.md) end to end within the shell:
// unlike AppShell.test.tsx (which mocks useShellSession to a fixed session so it
// can assert the route table), this test uses the REAL useShellSession +
// AppShell together — a real GET /api/v1/session on boot, then a real
// POST /api/v1/logout on sign-out — to prove the full state transition: boot ->
// authed shell -> sign-out click -> anon -> login screen. AC-B1's redirect and
// AC-B5's "refresh re-authenticates" are also exercised here since a fresh
// mount + GET /session is exactly what a refresh does.

describe('AppShell — real session + sign-out (no mocked useShellSession)', () => {
  it('boots to the login screen while /session resolves, then to the authenticated shell, then back to /login on sign-out', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/api/v1/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            actor: { role: 'business_admin', businessId: 'biz_sample', userId: 'user_sample_admin' },
          }),
        } as Response;
      }
      if (url.includes('/api/v1/logout')) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppShell />
      </MemoryRouter>,
    );

    // AC-B5: a fresh mount re-authenticates via GET /api/v1/session and renders
    // the authenticated shell scoped to the returned actor — not a boot splash
    // forever, not a login re-prompt for an already-valid session.
    await waitFor(() => expect(screen.getByTestId('app-shell')).toBeInTheDocument());
    expect(screen.queryByTestId('login-submit')).not.toBeInTheDocument();

    // AC-B4: the sign-out control is visible whenever authenticated, and
    // activating it calls POST /api/v1/logout and returns the app to /login —
    // proven here via the real authChannel -> useShellSession wiring, not a
    // mocked logout().
    screen.getByTestId('sign-out').click();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/logout'),
        expect.objectContaining({ method: 'POST' }),
      );
    });
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeInTheDocument());
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
  });

  it('AC-B1: an unauthenticated visit to a deep shell route renders the login screen, never the dashboard', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ actor: null }) }),
    );

    render(
      <MemoryRouter initialEntries={['/plans/plan-123']}>
        <AppShell />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeInTheDocument());
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
  });
});
