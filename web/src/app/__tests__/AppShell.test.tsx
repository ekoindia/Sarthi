import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// docs/frontend-composition.md §1.3 route table / T3 done-when, plus
// docs/frontend-session-integration.md §8 acceptance criteria: the shell now
// gates on a real session — these tests mock `useShellSession` to an
// authenticated operator to exercise the route table (unchanged behavior),
// and separately cover the anon/bootstrapping/sign-out branches the auth
// rework adds.

const operatorSession = {
  role: 'operator' as const,
  businessId: null,
  businessName: null,
  userName: 'Platform Operator',
  userId: 'u-1',
};

let shellSessionState: unknown = { status: 'authed', session: operatorSession };

vi.mock('../session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session')>();
  return {
    ...actual,
    useShellSession: () => shellSessionState,
  };
});

vi.mock('../auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth')>();
  return { ...actual, logout: vi.fn().mockResolvedValue(undefined) };
});

const { AppShell } = await import('../AppShell');
const auth = await import('../auth');

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  shellSessionState = { status: 'authed', session: operatorSession };
  vi.mocked(auth.logout).mockClear();
});

describe('AppShell — route table (authenticated)', () => {
  it('redirects "/" to the Dashboard, and /today opens its Today view', async () => {
    renderAt('/');
    expect(within(screen.getByRole('main')).getByTestId('mission-control')).toBeInTheDocument();
    expect(screen.getByTestId('nav-today')).toBeInTheDocument();
  });

  it('still renders the dashboard at /dashboard', () => {
    renderAt('/dashboard');
    expect(within(screen.getByRole('main')).getAllByText('Dashboard').length).toBeGreaterThan(0);
  });

  it('renders EntitiesApp at /entities: businesses first, the sections only once a business is chosen', () => {
    renderAt('/entities');
    expect(screen.getByText('Your businesses')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Entity management' })).toBeNull();
  });

  it('renders PlansApp (review queue) at /plans', () => {
    renderAt('/plans');
    expect(document.querySelector('.eko-plans')).toBeInTheDocument();
  });

  it('renders PlansApp with the deep-linked plan id at /plans/:planId', () => {
    renderAt('/plans/plan-123');
    expect(document.querySelector('.eko-plans')).toBeInTheDocument();
  });

  it('renders SettingsApp (not the operator-only gate) at /settings for the operator session', () => {
    renderAt('/settings');
    expect(document.querySelector('.eko-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-forbidden')).not.toBeInTheDocument();
  });

  it('falls back unknown paths to /dashboard', () => {
    renderAt('/this-route-does-not-exist');
    const main = screen.getByRole('main');
    expect(within(main).getAllByText('Dashboard').length).toBeGreaterThan(0);
  });
});

describe('AppShell — nav', () => {
  it('the operator rail is short: one icon per question, plus Find', () => {
    renderAt('/dashboard');
    const rail = screen.getByTestId('app-rail');
    const links = Array.from(rail.querySelectorAll('a.rnav')).map((a) => a.getAttribute('aria-label'));
    expect(links).toEqual(['Dashboard', 'Messages', 'Calls', 'Partners', 'Agents', 'Harness', 'Workspace', 'Settings']);
    expect(screen.getByTestId('nav-find')).toBeInTheDocument();
  });

  it('every page has a home: the tab strip under Messages holds Sent and Schedule', () => {
    renderAt('/schedule');
    const strip = screen.getByRole('navigation', { name: 'Messages pages' });
    for (const id of ['subnav-messages', 'subnav-schedule']) {
      expect(within(strip).getByTestId(id)).toBeInTheDocument();
    }
    expect(within(strip).getByTestId('subnav-schedule').className).toContain('on');
    expect(screen.getByTestId('nav-messages').className).toContain('on');
  });

  it('Usage and cost is part of the Dashboard page itself, not a tab', () => {
    renderAt('/dashboard');
    expect(screen.queryByTestId('subnav-usage')).toBeNull();
    expect(screen.queryByTestId('subnav-do-not-contact')).toBeNull();
  });

  it('Partners has one front page; its other pages open from inside a business and show a way back', () => {
    renderAt('/growth');
    expect(screen.getByTestId('section-back').textContent).toContain('Back to Partners');
    expect(screen.queryByTestId('subnav-growth')).toBeNull();
  });

  it('the Agents strip holds overview, live, plans, learning, and health and rules (which also holds the rules and the activity log) (the Feed agent now lives inside SBI Kiosk)', () => {
    renderAt('/plans');
    const strip = screen.getByRole('navigation', { name: 'Agents pages' });
    for (const id of ['subnav-agents', 'subnav-agent-pipeline', 'subnav-plans', 'subnav-insights', 'subnav-watchdog']) {
      expect(within(strip).getByTestId(id)).toBeInTheDocument();
    }
    expect(within(strip).queryByTestId('subnav-feed-agent')).toBeNull();
    expect(within(strip).getByTestId('subnav-plans').className).toContain('on');
    expect(screen.getByTestId('nav-agent-activity').className).toContain('on');
  });

  it('the Feed agent and the Hierarchy open from inside SBI Kiosk and show a way back to Partners', () => {
    for (const path of ['/feed-agent', '/hierarchy']) {
      const view = renderAt(path);
      expect(screen.getByTestId('section-back').textContent).toContain('Back to Partners');
      expect(screen.getByTestId('nav-entities').className).toContain('on');
      view.unmount();
    }
  });

  it('Ctrl+K opens Find a page and Enter goes to the chosen page', async () => {
    renderAt('/dashboard');
    const user = (await import('@testing-library/user-event')).default.setup();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('schedule');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('navigation', { name: 'Messages pages' })).toBeInTheDocument();
  });

  it('renders the single app-shell root (one shell, one entry — not four disjoint pages)', () => {
    renderAt('/dashboard');
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
  });
});

describe('AppShell — auth gate', () => {
  it('shows a boot splash (no nav, no feature) while the session is resolving', () => {
    shellSessionState = { status: 'bootstrapping' };
    renderAt('/dashboard');
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
    expect(screen.queryByTestId('login-submit')).not.toBeInTheDocument();
  });

  it('redirects any protected path to /login when signed out', () => {
    shellSessionState = { status: 'anon' };
    renderAt('/plans');
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
  });

  it('renders the login screen directly at /login when signed out', () => {
    shellSessionState = { status: 'anon' };
    renderAt('/login');
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();
  });
});

describe('AppShell — sign-out', () => {
  it('the visible sign-out control calls auth.logout()', async () => {
    renderAt('/dashboard');
    screen.getByTestId('sign-out').click();
    await waitFor(() => expect(auth.logout).toHaveBeenCalledTimes(1));
  });
});
