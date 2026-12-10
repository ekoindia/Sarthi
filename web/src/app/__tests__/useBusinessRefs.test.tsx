import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { useBusinessRefs } from '../useBusinessRefs';
import * as businessesApi from '../../features/entities/api/businesses';

// docs/architecture/frontend-composition.md §2 — new hook: calls listBusinesses() once and
// maps Business -> the slim BusinessRef shape Plans wants; [] while loading/on error.

vi.mock('../../features/entities/api/businesses', () => ({
  listBusinesses: vi.fn(),
}));

function Probe() {
  const refs = useBusinessRefs();
  return (
    <ul data-testid="refs">
      {refs.map((r) => (
        <li key={r.id}>{r.id}|{r.external_ref}|{r.name}</li>
      ))}
    </ul>
  );
}

describe('useBusinessRefs', () => {
  beforeEach(() => {
    vi.mocked(businessesApi.listBusinesses).mockReset();
  });

  it('maps Business {id,external_ref,name} into BusinessRef, dropping other fields', async () => {
    vi.mocked(businessesApi.listBusinesses).mockResolvedValue({
      data: [
        { id: 'biz-1', external_ref: 'TRADING', name: 'Eko Trading', status: 'active' },
        { id: 'biz-2', external_ref: 'RETAIL', name: 'Eko Retail', status: 'active' },
      ],
      page: { total_count: 2 },
    } as any);

    render(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('refs').children).toHaveLength(2);
    });
    expect(screen.getByText('biz-1|TRADING|Eko Trading')).toBeInTheDocument();
    expect(screen.getByText('biz-2|RETAIL|Eko Retail')).toBeInTheDocument();
    expect(businessesApi.listBusinesses).toHaveBeenCalledTimes(1);
  });

  it('returns [] while loading and stays [] if the fetch rejects', async () => {
    vi.mocked(businessesApi.listBusinesses).mockRejectedValue(new Error('boom'));

    render(<Probe />);

    expect(screen.getByTestId('refs').children).toHaveLength(0);
    await waitFor(() => {
      expect(businessesApi.listBusinesses).toHaveBeenCalled();
    });
    expect(screen.getByTestId('refs').children).toHaveLength(0);
  });
});
