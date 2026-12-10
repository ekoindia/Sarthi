import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { CommissionSheet } from '../components/CommissionSheet';

const ok = (d: unknown) => Promise.resolve(new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }));
const stub = (handler: (path: string) => Promise<Response>) => vi.stubGlobal('fetch', vi.fn((url: string) => handler(String(url).replace(/^.*\/api\/v1/, '').split('?')[0])));
afterEach(() => vi.unstubAllGlobals());

const PREVIEW = {
  ok: true, month: 'Oct-26', filename: 'oct.csv', mapping: { code: 'CSP Code', commission: 'Commission', product: 'Product', month: null }, rows: 5, csps: 5, skipped: 0, total_inr: 8_100_000, estimate_inr: 8_000_000, error_pct: -1.23, unmapped_csps: 0,
  by_rm: [{ rm: 'Vandana', estimate_inr: 4_000_000, actual_inr: 4_200_000, error_pct: -4.76 }, { rm: 'Amuda', estimate_inr: 1_600_000, actual_inr: 1_400_000, error_pct: 14.29 }],
};

describe('CommissionSheet (inside the ended month card)', () => {
  it('reads the sheet and sets it beside the estimate, the total and each RM, and saves only when confirmed, then asks the card to reload', async () => {
    let saved = false;
    const onSaved = vi.fn();
    stub(async (path) => {
      if (path === '/commission/sheet/preview') return ok(PREVIEW);
      if (path === '/commission/sheet') { saved = true; return ok({ ...PREVIEW, saved: true }); }
      return ok({});
    });
    render(<CommissionSheet businessId="b1" month="Oct-26" onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Commission sheet for October 2026'), { target: { files: [new File(['CSP Code,Product,Commission\nC1,APY,1\n'], 'oct.csv', { type: 'text/csv' })] } });
    const pv = await screen.findByTestId('cc-sheet-preview');
    expect(pv.textContent).toContain('₹81,00,000');
    expect(pv.textContent).toContain('₹80,00,000');
    expect(pv.textContent).toContain('1.23% below the actual');
    expect(pv.textContent).toContain('CSP Code');
    expect(within(pv).getByText('Vandana')).toBeInTheDocument();
    expect(within(pv).getByText('14.29% above the actual')).toBeInTheDocument();
    expect(saved).toBe(false);
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(within(pv).getByTestId('cc-save'));
    await waitFor(() => expect(saved).toBe(true));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Saved as the real commission for October 2026/)).toBeInTheDocument();
  });

  it('a sheet it cannot read says which headings it saw', async () => {
    stub(async (path) => (path === '/commission/sheet/preview' ? ok({ ok: false, error: 'Could not find a CSP code column and a commission column in the first rows of the sheet.', headings: ['Name', 'Phone'] }) : ok({})));
    render(<CommissionSheet businessId="b1" month="Oct-26" onSaved={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Commission sheet for October 2026'), { target: { files: [new File(['x'], 'bad.csv')] } });
    const err = await screen.findByTestId('cc-sheet-error');
    expect(err.textContent).toContain('Name, Phone');
  });
});
