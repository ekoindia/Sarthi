import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppShell } from '../../web/src/app/AppShell';

// Acceptance criteria under test (requester ask #3, docs/product/changes/DESIGN-CHANGE.md §6.1/§6.2):
//   "Eko logo must be present in the login screen as well as left hand top of each
//   screen for all logins."
//
// The component-level work for this ask already exists and is well-tested in
// isolation: apps/web/src/shell/{EkoLogo,AppRail,AppFrame}.tsx (apps/web/src/shell/__tests__/*)
// and apps/web/src/features/auth/LoginPage.tsx (apps/web/src/features/auth/__tests__/LoginPage.test.tsx)
// both render a real <img alt="Eko"> and pass their own suites.
//
// This file tests something those suites cannot: whether the REAL, MOUNTED app
// (apps/web/src/main.tsx -> AppShell, the exact module the browser loads) actually uses
// any of that redesigned work. It renders the unmodified `AppShell` export directly
// (no shell/AppFrame, no features/auth/LoginPage substituted in) exactly the way
// apps/web/src/app/__tests__/AppShell.test.tsx does, and looks for the same accessible
// "Eko" image the isolated component suites assert on.

vi.mock('../../web/src/app/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../web/src/app/session')>();
  return { ...actual, useShellSession: vi.fn() };
});

vi.mock('../../web/src/app/useBusinessRefs', () => ({
  useBusinessRefs: () => [],
}));

const { useShellSession } = await import('../../web/src/app/session');

function renderShellAt(path: string, state: unknown) {
  vi.mocked(useShellSession).mockReturnValue(state as ReturnType<typeof useShellSession>);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell />
    </MemoryRouter>,
  );
}

const operatorSession = {
  role: 'operator' as const,
  businessId: null,
  businessName: null,
  userName: 'Platform Operator',
  userId: 'u-1',
};

describe('AC1 — real /login screen shows the Eko logo (ask #3)', () => {
  it('renders an accessible "Eko" image on the login screen the app actually mounts', () => {
    renderShellAt('/login', { status: 'anon' });

    // Sanity: this is really the login screen (same testid the redesign's own
    // suites and the e2e spec key off).
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();

    const logo = screen.queryByRole('img', { name: 'Eko' });
    expect(
      logo,
      'FAIL: the mounted AppShell renders apps/web/src/app/LoginPage.tsx (a blank ' +
        '`.mark` placeholder square), not the redesigned apps/web/src/features/auth/LoginPage.tsx ' +
        'that actually carries the real Eko <img>. The redesigned login screen is built and ' +
        'unit-tested but never wired into the app the browser loads — see test-report.md.',
    ).not.toBeNull();
  });
});

describe('AC2 — the Eko logo is pinned top-left of every authenticated screen (ask #3)', () => {
  const routes = ['/dashboard', '/entities', '/plans', '/settings'];

  it.each(routes)('shows an accessible "Eko" image in the shell chrome at %s', (path) => {
    renderShellAt(path, { status: 'authed', session: operatorSession });

    // Sanity: this is really the authenticated shell.
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();

    const logo = screen.queryByRole('img', { name: 'Eko' });
    expect(
      logo,
      'FAIL: the mounted AuthenticatedShell (apps/web/src/app/AppShell.tsx) still renders the ' +
        'old plain-text `.app-nav` sidebar ("Goal-Based Agent Builder" text, no <img> anywhere). ' +
        'The redesigned rail (apps/web/src/shell/AppRail.tsx, which does pin a real <EkoLogo> top-left ' +
        'and is unit-tested to do so) is never imported by AppShell.tsx — see test-report.md.',
    ).not.toBeNull();
  });
});
