import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// docs/team-management-prd.md §1/§4 rule 5 — Settings nav gating per role (Change B):
// operator and business_admin both get a Settings link (to different sections);
// standard_user gets none, on any screen, at any route. Mocks useShellSession to an
// authenticated session of each non-operator role (keeping the real adapters).

vi.mock('../session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session')>();
  return {
    ...actual,
    useShellSession: vi.fn(),
  };
});

vi.mock('../../features/settings/api/usersApi', () => ({
  listUsers: vi.fn().mockResolvedValue({ users: [] }),
  createUser: vi.fn(),
  setUserStatus: vi.fn(),
}));

const { AppShell } = await import('../AppShell');
const { useShellSession } = await import('../session');

function renderAt(path: string, session: unknown) {
  vi.mocked(useShellSession).mockReturnValue({ status: 'authed', session } as ReturnType<typeof useShellSession>);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe('AppShell — nav gating per role (Change B)', () => {
  it('shows the Settings nav link (-> Team) for a business_admin session', async () => {
    renderAt('/dashboard', {
      role: 'business_admin',
      businessId: 'biz-42',
      businessName: 'Eko Trading',
      userName: 'Priya',
      userId: 'u-42',
    });
    expect(screen.getByTestId('nav-today')).toBeInTheDocument();
    expect(screen.getByTestId('nav-entities')).toBeInTheDocument();
    expect(screen.getByTestId('nav-agent-activity')).toBeInTheDocument();
    expect(screen.getByTestId('nav-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-plans')).not.toBeInTheDocument(); // Plans is a tab under Agents now
  });

  it('hides the Settings nav link entirely for a standard_user session', async () => {
    renderAt('/dashboard', {
      role: 'standard_user',
      businessId: 'biz-42',
      businessName: 'Eko Trading',
      userName: 'Amit',
      userId: 'u-99',
    });
    expect(screen.getByTestId('nav-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('nav-entities')).toBeInTheDocument();
    expect(screen.getByTestId('nav-agent-activity')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-settings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nav-today')).not.toBeInTheDocument(); // Today is for operators and business admins
    expect(screen.queryByTestId('nav-workspace')).not.toBeInTheDocument();
  });

  it('a standard_user typing /settings directly reaches no Team or LLM content', async () => {
    renderAt('/settings', {
      role: 'standard_user',
      businessId: 'biz-42',
      businessName: 'Eko Trading',
      userName: 'Amit',
      userId: 'u-99',
    });
    expect(screen.queryByTestId('settings-team')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-card')).not.toBeInTheDocument();
  });
});
