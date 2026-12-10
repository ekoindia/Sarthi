import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UsageStrip } from '../components/UsageStrip';

const usage = {
  limit: { monthly: 10000, used_this_month: 8000, pct: 80, state: 'near' },
  business: { id: 'b1', name: 'SBI Kiosk' },
  rates: { set: true },
  months: [
    { month: '2026-09', whatsapp: 100, email: 50, call: 5, total: 155, cost_inr: 300 },
    { month: '2026-10', whatsapp: 7000, email: 1000, call: 20, total: 8020, cost_inr: 4200 },
  ],
  totals: { whatsapp: 7100, email: 1050, call: 25, total: 8175, cost_inr: 4500 },
};
const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => ok(usage))));
afterEach(() => vi.unstubAllGlobals());

describe('UsageStrip', () => {
  it('shows this month on four cards and opens the six-month table when one is clicked', async () => {
    render(<UsageStrip businessId="b1" />);
    const wa = await screen.findByRole('button', { name: /WhatsApp this month: 7,000/ });
    expect(screen.getByRole('button', { name: /Cost this month: ₹4,200/ })).toBeTruthy();
    expect(screen.getByText('8,000 of 10,000 messages used')).toBeTruthy();
    fireEvent.click(wa);
    expect(screen.getByRole('dialog', { name: /last 6 months/ })).toBeTruthy();
    expect(screen.getByText('Sep 2026')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows nothing when no business is chosen', () => {
    const { container } = render(<UsageStrip />);
    expect(container.textContent).toBe('');
  });
});
