import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SampleDataPage } from '../components/SampleDataPage';

let calls: Array<{ url: string; method?: string }>;
let status = 200;
beforeEach(() => {
  calls = [];
  status = 200;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method });
    const body = status === 200 ? { businessId: 'demo-network', name: 'Demo Network (sample data)', partners: 36 } : { error: { message: 'Only an operator can create the sample business.' } };
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('SampleDataPage', () => {
  it('explains what it makes and says where to find it afterwards', async () => {
    render(<SampleDataPage />);
    expect(screen.getByText(/nothing can be sent or dialled/)).toBeTruthy();
    fireEvent.click(screen.getByText('Create or refresh the sample business'));
    expect((await screen.findByRole('status')).textContent).toMatch(/36 sample partners/);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toContain('/demo/seed');
  });

  it('shows the reason when it is refused', async () => {
    status = 403;
    render(<SampleDataPage />);
    fireEvent.click(screen.getByText('Create or refresh the sample business'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Only an operator/);
  });
});
