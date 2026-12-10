import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BusinessesPage } from '../BusinessesPage';
import { SessionProvider } from '../../session/SessionContext';
import * as businessesApi from '../../api/businesses';
import type { Business } from '../../types';

// functional-spec.md §1.6 AC1 / AC2 — Business create/edit/deactivate is
// Platform-Operator-only; a Business Admin gets no such controls at all.

vi.mock('../../api/businesses', () => ({
  listBusinesses: vi.fn(),
  createBusiness: vi.fn(),
  updateBusiness: vi.fn(),
  archiveBusiness: vi.fn(),
  businessesBulkUploadPath: '/businesses',
}));

function makeBusiness(overrides: Partial<Business> = {}): Business {
  return {
    id: 'biz-1',
    external_ref: 'TRADING',
    name: 'Eko Trading',
    status: 'active',
    default_currency: 'INR',
    default_timezone: 'Asia/Kolkata',
    default_locale: 'en-IN',
    default_channels_allowed: ['sms', 'whatsapp'],
    nudge_frequency_cap: null,
    contact_email: null,
    notes: null,
    created_at: '2026-01-01T00:00:00Z',
    created_by: 'op-1',
    updated_at: '2026-01-01T00:00:00Z',
    updated_by: 'op-1',
    ...overrides,
  } as Business;
}

describe('BusinessesPage — role-based access (functional-spec §1.6 AC1/AC2)', () => {
  beforeEach(() => {
    vi.mocked(businessesApi.listBusinesses).mockResolvedValue({
      data: [makeBusiness()],
      page: { total_count: 1 },
    } as any);
  });

  it('AC1: a Platform Operator sees the "New Business" action and per-row Edit/Deactivate controls', async () => {
    render(
      <SessionProvider value={{ role: 'operator', businessId: null, userName: 'Op' }}>
        <BusinessesPage />
      </SessionProvider>,
    );

    expect(await screen.findByText('Eko Trading')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New Business|\+ Business/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
  });

  it('AC2: a Business Admin cannot create, edit, or deactivate a Business — no such controls render, even for their own business', async () => {
    render(
      <SessionProvider value={{ role: 'business_admin', businessId: 'biz-1', userName: 'Admin' }}>
        <BusinessesPage />
      </SessionProvider>,
    );

    expect(await screen.findByText('Eko Trading')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Business|\+ Business/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });

  it('AC1: creating a Business calls the create API and refreshes the list so it appears in the same session', async () => {
    const user = userEvent.setup();
    vi.mocked(businessesApi.createBusiness).mockResolvedValue(makeBusiness({ id: 'biz-2', name: 'New Biz', external_ref: 'NEWBIZ' }));

    render(
      <SessionProvider value={{ role: 'operator', businessId: null, userName: 'Op' }}>
        <BusinessesPage />
      </SessionProvider>,
    );

    await screen.findByText('Eko Trading');
    const listCallsBeforeSubmit = vi.mocked(businessesApi.listBusinesses).mock.calls.length;

    await user.click(screen.getByRole('button', { name: /New Business|\+ Business/i }));

    const dialog = await screen.findByRole('dialog').catch(() => document.body);
    const scope = within(dialog as HTMLElement);
    await user.type(scope.getByPlaceholderText('e.g. TRADING'), 'NEWBIZ');
    await user.type(scope.getByPlaceholderText('Eko Trading'), 'New Biz');
    await user.click(scope.getByRole('button', { name: 'Create Business' }));

    await waitFor(() => expect(businessesApi.createBusiness).toHaveBeenCalledTimes(1));
    // The list must be re-fetched after a successful create so the new Business
    // appears without requiring a manual reload (§1.6 AC1: "within the same session").
    await waitFor(() =>
      expect(vi.mocked(businessesApi.listBusinesses).mock.calls.length).toBeGreaterThan(listCallsBeforeSubmit),
    );
  });
});
