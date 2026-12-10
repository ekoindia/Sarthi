import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ProductProjection } from '../components/ProductProjection';

const item = (o: Record<string, unknown>) => ({
  key: 'apy', label: 'APY', kind: 'count', has_daily: true, target: 3830, mtd: 601, same_days_last_month: 915, prev_month_total: 1309, vs_same_days_pct: -34.3,
  pace: { month: 42.9, last7: 39.1, last_month: 60 }, pace_change_pct: -28.5, projected: 940, pct_of_target: 24.5, needed_per_day: 323.6,
  active_partners: 211, active_partners_same_days_last_month: 270, status: 'behind', trend: 'down', ...o,
});
const base = {
  available: true, month: 'Oct-26', prev_month: 'Sep-26', as_of: '2026-10-21', basis: 'reference',
  days: { elapsed: 21, left: 10, in_month: 31, last_month: 30 }, commission: { available: true, method: 'Projected transactions = x', caveat: 'This is an estimate', feasibility: 'A stretch: it needs a deliberate, sustained lift.', last_bc_month: 'Sep-26', last_month_commission_actual: 8299188, last_month_txns_actual: 305965, commission_per_txn_last_month: 27.12, this_month_txns_so_far: 219787, day_of_month: 21, days_in_month: 31, days_remaining: 10, projected_full_month_txns: 324447, projected_commission_this_month: 8800519, pct_change_vs_last_month_actual: 6, same_day_window_last_month_txns: 225597, pace_pct_change_vs_same_window_last_month: -2.6, goal: 10000000, estimated_commission_earned_so_far: 5961000, actual_pace_per_day_so_far: 283857, commission_still_needed_to_hit_target: 4039000, commission_needed_per_remaining_day: 403900, current_daily_transaction_pace: 10466, required_daily_transaction_pace_to_hit_target: 14893, extra_transactions_needed_per_day: 4427 }, data_gaps: { this_month: 0, last_month: 2 },
  bases: [{ key: 'month', label: 'This month so far' }, { key: 'last7', label: 'Last 7 days' }, { key: 'lastmonth', label: 'Same as last month' }],
  items: [item({}), item({ key: 'pmjjby', label: 'PMJJBY', target: 3805, mtd: 2363, projected: 3490, pct_of_target: 91.7, status: 'close', vs_same_days_pct: -2.1, pace_change_pct: -2.6, trend: 'flat' }),
    item({ key: 'rd', label: 'RD', has_daily: false, mtd: 40, target: 100, pace: null, projected: null, pct_of_target: null, needed_per_day: null, status: 'no_daily', same_days_last_month: null, vs_same_days_pct: null, pace_change_pct: null, active_partners_same_days_last_month: null })],
};
const detail = { ...base, detail: { key: 'apy', label: 'APY', days: [1, 2, 3], this_month: [4, 34, 68], last_month: [56, 98, 162], last_month_full: [], top_now: [{ code: 'A1', name: 'Asha', rm: 'Vandana', now: 28, before: 56 }], slowed: [{ code: 'A2', name: 'Bhola', rm: null, now: 1, before: 17, drop: 16 }], went_quiet: [{ code: 'A3', name: 'Chandan', rm: null, now: 0, before: 15 }], went_quiet_count: 12 } };
let urls: string[];
const ok = (d: unknown) => Promise.resolve(new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
  urls = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => { urls.push(String(url)); return ok(String(url).includes('product=') ? detail : base); }));
});
afterEach(() => vi.unstubAllGlobals());

describe('ProductProjection', () => {
  it('shows every product with all its numbers, and says up to which day the numbers go', async () => {
    render(<ProductProjection businessId="b1" />);
    const apy = await screen.findByTestId('pp-row-apy');
    expect(apy.textContent).toContain('APY');
    for (const piece of ['3,830', '601', '915', '▼ 34.3%', '42.9', '940', '25%', '323.6', '211', 'Behind']) expect(apy.textContent).toContain(piece);
    expect(screen.getByTestId('pp-row-pmjjby').textContent).toContain('Close');
    expect(screen.getByTestId('pp-row-rd').textContent).toContain('Month total only');
    expect(screen.getByText(/Counted up to 21 October/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('2 days of September 2026');
  });

  it('shows every parameter of the commission projection, in words', async () => {
    render(<ProductProjection businessId="b1" />);
    const box = await screen.findByTestId('commission-projection');
    for (const piece of ['₹88.0 lakh', '₹83.0 lakh', '+6%', '₹27.1', '2,19,787', '3,24,447', '2,25,597', '-2.6%', '₹1.00 cr', 'A stretch', 'Extra transactions per day needed', '4,427']) expect(box.textContent).toContain(piece);
    expect(box.textContent).toContain('September 2026');
  });

  it('the projection basis is a dropdown and asks the server again for the chosen basis', async () => {
    render(<ProductProjection businessId="b1" />);
    await screen.findByTestId('pp-row-apy');
    fireEvent.change(screen.getByLabelText('Projection based on'), { target: { value: 'last7' } });
    await waitFor(() => expect(urls.some((u) => u.includes('basis=last7'))).toBe(true));
  });

  it('clicking a product opens its day-by-day picture and who slowed or went quiet; month-only products do not open', async () => {
    render(<ProductProjection businessId="b1" />);
    fireEvent.click(await screen.findByTestId('pp-row-apy'));
    const box = await screen.findByRole('dialog', { name: /APY in detail/ });
    await within(box).findByText('Slowed the most');
    expect(within(box).getByText('Bhola')).toBeTruthy();
    expect(within(box).getByText('Went quiet (12)')).toBeTruthy();
    expect(within(box).getByText('Chandan')).toBeTruthy();
    expect(within(box).getByRole('img', { name: /added up day by day/ })).toBeTruthy();
    fireEvent.click(within(box).getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('pp-row-rd'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so plainly when the numbers are not available, and stays out of the way with no business', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok({ available: false, reason: 'There are no daily numbers yet.' })));
    const { container, rerender } = render(<ProductProjection businessId="b1" />);
    expect(await screen.findByText('There are no daily numbers yet.')).toBeTruthy();
    rerender(<ProductProjection />);
    expect(container.textContent).toBe('');
  });
});
