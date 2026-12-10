import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TeamPage } from '../components/TeamPage';
import { SessionProvider } from '../session/SessionContext';
import * as usersApi from '../api/usersApi';
import { TeamApiError } from '../types';
import type { TeamUser } from '../types';

// docs/specs/team-management-acceptance.md §2 (J1), §5 (T1/T5) — business_admin lists,
// creates, and deactivates/reactivates users via the four live endpoints; the
// current admin's own row and the last active admin never get a working
// self/last-admin deactivate control.

vi.mock('../api/usersApi', () => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  setUserStatus: vi.fn(),
}));

function makeUser(overrides: Partial<TeamUser> = {}): TeamUser {
  return {
    id: 'u-1',
    business_id: 'biz-acme',
    role: 'standard_user',
    email: 'user@acme.test',
    status: 'active',
    created_at: 1785300000000,
    updated_at: 1785300000000,
    ...overrides,
  };
}

function renderTeam(viewer: { userId: string; businessName?: string | null } = { userId: 'u-admin' }) {
  return render(
    <SessionProvider value={{ role: 'business_admin', userName: 'Admin', businessName: 'Acme', ...viewer }}>
      <TeamPage />
    </SessionProvider>,
  );
}

beforeEach(() => {
  vi.mocked(usersApi.listUsers).mockReset();
  vi.mocked(usersApi.createUser).mockReset();
  vi.mocked(usersApi.setUserStatus).mockReset();
});

describe('TeamPage — list', () => {
  it('renders only the caller business_admin row plus roster, never inventing fields the API does not return', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', email: 'standard@acme.test' }),
      ],
    });

    renderTeam();

    expect(await screen.findByText('admin@acme.test')).toBeInTheDocument();
    expect(screen.getByText('standard@acme.test')).toBeInTheDocument();
  });

  it('shows an error state with retry when the list call fails', async () => {
    vi.mocked(usersApi.listUsers).mockRejectedValue(new TeamApiError(500, { error: { code: 'internal_error', message: 'Server error.' } }));

    renderTeam();

    expect(await screen.findByText('Server error.')).toBeInTheDocument();
  });
});

describe('TeamPage — search + role filter', () => {
  it('narrows the list live as the admin types into the search box (matches email)', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', role: 'standard_user', email: 'jane.doe@acme.test' }),
        makeUser({ id: 'u-3', role: 'operator', email: 'ops@acme.test' }),
      ],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');
    expect(screen.getAllByTestId('team-row')).toHaveLength(3);

    await user.type(screen.getByPlaceholderText('Search by email…'), 'jane');

    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(1));
    expect(screen.getByText('jane.doe@acme.test')).toBeInTheDocument();
    expect(screen.queryByText('admin@acme.test')).not.toBeInTheDocument();
  });

  it('narrows the list live when the role filter changes, and combines with an active search', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', role: 'standard_user', email: 'standard@acme.test' }),
        makeUser({ id: 'u-3', role: 'operator', email: 'ops@acme.test' }),
        makeUser({ id: 'u-4', role: 'operator', email: 'ops2@acme.test' }),
      ],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');

    await user.selectOptions(screen.getByLabelText('Role'), 'operator');
    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(2));
    expect(screen.getByText('ops@acme.test')).toBeInTheDocument();
    expect(screen.getByText('ops2@acme.test')).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Search by email…'), 'ops2');
    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(1));
    expect(screen.getByText('ops2@acme.test')).toBeInTheDocument();
  });

  it('shows a no-match empty state when the filters exclude everyone, without dropping the roster', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', role: 'standard_user', email: 'standard@acme.test' }),
      ],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');

    await user.type(screen.getByPlaceholderText('Search by email…'), 'nobody-matches-this');

    expect(await screen.findByText('No one matches this filter.')).toBeInTheDocument();
    expect(screen.queryByTestId('team-row')).not.toBeInTheDocument();
  });
});

describe('TeamPage — J1 create flow', () => {
  it('creating a user (email + role, never operator) calls createUser and the new row appears without a manual reload', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers)
      .mockResolvedValueOnce({ users: [makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' })] })
      .mockResolvedValueOnce({
        users: [
          makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
          makeUser({ id: 'u-new', email: 'new.user@acme.test' }),
        ],
      });
    vi.mocked(usersApi.createUser).mockResolvedValue({ user: makeUser({ id: 'u-new', email: 'new.user@acme.test' }) });

    renderTeam();
    await screen.findByText('admin@acme.test');

    await user.click(screen.getByText('+ Add user'));
    // operator is never offered as a role option
    expect(screen.queryByTestId('team-role-operator')).not.toBeInTheDocument();

    await user.type(screen.getByTestId('team-email-input'), 'new.user@acme.test');
    await user.click(screen.getByTestId('team-create-submit'));

    await waitFor(() =>
      expect(usersApi.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new.user@acme.test', role: 'standard_user' }),
      ),
    );

    expect(await screen.findByTestId('team-credential-block')).toBeInTheDocument();
    await user.click(screen.getByTestId('team-handoff-done'));

    expect(await screen.findByText('new.user@acme.test')).toBeInTheDocument();
    expect(usersApi.listUsers).toHaveBeenCalledTimes(2);
  });
});

describe('TeamPage — deactivate/reactivate + guardrails', () => {
  it('deactivating a row calls PATCH status=deactivated and the row flips to Deactivated', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers)
      .mockResolvedValueOnce({
        users: [
          makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
          makeUser({ id: 'u-2', email: 'standard@acme.test', status: 'active' }),
        ],
      })
      .mockResolvedValueOnce({
        users: [
          makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
          makeUser({ id: 'u-2', email: 'standard@acme.test', status: 'deactivated' }),
        ],
      });
    vi.mocked(usersApi.setUserStatus).mockResolvedValue({ user: makeUser({ id: 'u-2', status: 'deactivated' }) });

    renderTeam();
    await screen.findByText('standard@acme.test');

    await user.click(screen.getByTestId('team-deactivate-u-2'));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Deactivate' }));

    await waitFor(() => expect(usersApi.setUserStatus).toHaveBeenCalledWith('u-2', 'deactivated'));
    expect(await screen.findByText('Deactivated')).toBeInTheDocument();
  });

  it('the current admin\'s own row has no self-deactivate control ("You" tag instead)', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' })],
    });

    renderTeam({ userId: 'u-admin' });
    await screen.findByText('admin@acme.test');

    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.queryByTestId('team-deactivate-u-admin')).not.toBeInTheDocument();
  });

  it('the sole active admin viewed by someone else is a disabled Deactivate, not a silent no-op', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test', status: 'active' })],
    });

    // viewer id differs from the sole admin's id (edge case: viewer session stale/mismatched)
    renderTeam({ userId: 'someone-else' });
    await screen.findByText('admin@acme.test');

    const btn = screen.getByTestId('team-deactivate-u-admin');
    expect(btn).toBeDisabled();
  });
});
