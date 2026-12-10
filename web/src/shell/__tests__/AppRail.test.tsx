import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRail, type RailNavItem } from '../AppRail';

const NAV: RailNavItem[] = [
  { to: '/dashboard', label: 'Home', icon: 'dashboard', testid: 'nav-dashboard' },
  { to: '/entities', label: 'Entities', icon: 'entities', testid: 'nav-entities' },
  { to: '/plans', label: 'Plans', icon: 'plans', testid: 'nav-plans' },
];

function renderRail(path: string, onSignOut = vi.fn()) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRail nav={NAV} user={{ name: 'Priya Menon', title: 'Operator' }} onSignOut={onSignOut} />
    </MemoryRouter>,
  );
  return onSignOut;
}

describe('AppRail — the frosted global icon rail (DESIGN-CHANGE §6.2)', () => {
  it('pins the real Eko logo top-left of the rail (ask #3)', () => {
    renderRail('/dashboard');
    const rail = screen.getByTestId('app-rail');
    expect(within(rail).getByTestId('eko-logo')).toBeInTheDocument();
    expect(within(rail).getByRole('img', { name: 'Eko' })).toBeInTheDocument();
  });

  it('renders every passed nav item with its stable test-id and label', () => {
    renderRail('/dashboard');
    for (const item of NAV) {
      const link = screen.getByTestId(item.testid!);
      expect(link).toHaveAttribute('href', item.to);
      expect(within(link).getByText(item.label)).toBeInTheDocument();
    }
  });

  it('marks exactly the current route active with the single selection accent', () => {
    renderRail('/plans');
    expect(screen.getByTestId('nav-plans').className).toContain('on');
    expect(screen.getByTestId('nav-dashboard').className).not.toContain('on');
  });

  it('shows the user avatar with initials derived from the name', () => {
    renderRail('/dashboard');
    expect(screen.getByTestId('app-user')).toHaveTextContent('PM');
  });

  it('invokes onSignOut when the sign-out button is pressed', async () => {
    const onSignOut = renderRail('/dashboard');
    await userEvent.click(screen.getByTestId('sign-out'));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
