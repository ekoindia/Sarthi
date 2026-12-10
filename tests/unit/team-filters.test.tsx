import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TeamPage } from '../../web/src/features/settings/components/TeamPage';
import { SessionProvider } from '../../web/src/features/settings/session/SessionContext';
import * as usersApi from '../../web/src/features/settings/api/usersApi';
import type { TeamUser } from '../../web/src/features/settings/types';

// Acceptance criteria under test (requirement: "On the Team screen, add a search box
// (matches user name/email) and a role filter (Operator / Admin / Standard) that narrow
// the displayed user list live as you type or change the filter."):
//   AC1 — search box narrows the list live, case-insensitively, as the admin types
//   AC2 — role filter offers exactly the three roles (Operator / Admin / Standard) plus
//         an "all" option, and narrows the list live on change
//   AC3 — search and role filter combine (intersect), not just whichever changed last
//   AC4 — "matches user name": TeamUser carries no `name` field anywhere in the data
//         model, so the search box can only ever match email (documented gap — see
//         docs/product/tracks/team-filters-e2e/test-report.md)

vi.mock('../../web/src/features/settings/api/usersApi', () => ({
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

function renderTeam() {
  return render(
    <SessionProvider value={{ role: 'business_admin', userName: 'Admin', businessName: 'Acme', userId: 'u-admin' }}>
      <TeamPage />
    </SessionProvider>,
  );
}

beforeEach(() => {
  vi.mocked(usersApi.listUsers).mockReset();
  vi.mocked(usersApi.createUser).mockReset();
  vi.mocked(usersApi.setUserStatus).mockReset();
});

describe('AC1 — search box narrows the roster live, case-insensitively', () => {
  it('matches an email substring regardless of the case typed', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', role: 'standard_user', email: 'Jane.Doe@acme.test' }),
      ],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');

    await user.type(screen.getByPlaceholderText('Search by email…'), 'JANE');

    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(1));
    expect(screen.getByText('Jane.Doe@acme.test')).toBeInTheDocument();
  });
});

describe('AC2 — role filter offers exactly Operator / Admin / Standard (+ all)', () => {
  it('renders the four expected <option>s, no more, no fewer', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' })],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');

    const select = screen.getByLabelText('Role') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => ({ value: o.value, label: o.textContent }));

    expect(options).toEqual([
      { value: 'all', label: 'All roles' },
      { value: 'operator', label: 'Operator' },
      { value: 'business_admin', label: 'Admin' },
      { value: 'standard_user', label: 'Standard' },
    ]);
  });
});

describe('AC3 — search and role filter intersect live', () => {
  it('narrowing by role then adding a search term keeps only rows matching both', async () => {
    const user = userEvent.setup();
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [
        makeUser({ id: 'u-admin', role: 'business_admin', email: 'admin@acme.test' }),
        makeUser({ id: 'u-2', role: 'standard_user', email: 'alice@acme.test' }),
        makeUser({ id: 'u-3', role: 'standard_user', email: 'bob@acme.test' }),
      ],
    });

    renderTeam();
    await screen.findByText('admin@acme.test');

    await user.selectOptions(screen.getByLabelText('Role'), 'standard_user');
    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(2));

    await user.type(screen.getByPlaceholderText('Search by email…'), 'alice');
    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(1));
    expect(screen.getByText('alice@acme.test')).toBeInTheDocument();

    // widening the role filter back to "all" while the search term stays put re-narrows
    // by search alone, proving the two filters are independent, composable predicates.
    await user.selectOptions(screen.getByLabelText('Role'), 'all');
    await waitFor(() => expect(screen.getAllByTestId('team-row')).toHaveLength(1));
    expect(screen.getByText('alice@acme.test')).toBeInTheDocument();
  });
});

describe('AC4 — "matches user name" claim vs. the actual data model', () => {
  it('TeamUser carries no name field, so the search box has only email to match against', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({
      users: [makeUser({ id: 'u-1', email: 'someone@acme.test' })],
    });

    renderTeam();
    const row = await screen.findByTestId('team-row');

    // The user object returned by the API/hook is exactly TeamUser — id, business_id,
    // role, email, status, created_at, updated_at. There is no `name` anywhere in the
    // `user` table (db/migrations/0006_users.sql, 0007_user_roles_status.sql) or in the
    // TeamUser type, so a search box literally cannot "match user name" today; it can
    // only ever match email. This is a product/data-model gap, not something a frontend
    // test can paper over — flagged in docs/product/tracks/team-filters-e2e/test-report.md.
    expect('name' in makeUser()).toBe(false);
    expect(row).toHaveTextContent('someone@acme.test');
  });
});
