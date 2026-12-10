import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UsagePage, monthName } from '../components/UsagePage';

let usage: unknown;
const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/usage')) return ok(usage);
  return ok({ error: { message: 'unexpected' } }, 404);
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

const months = [
  { month: '2026-09', whatsapp: 1200, email: 300, call: 0, total: 1500, cost_inr: 1050 },
  { month: '2026-10', whatsapp: 800, email: 250, call: 40, total: 1090, cost_inr: 785 },
];
const base = { business: { id: 'b1', name: 'SBI Kiosk' }, months, limit: { monthly: 0, used_this_month: 1090, pct: null, state: 'none' } };

describe('UsagePage', () => {
  it('lists each month, newest first, with totals — and a cost column when prices are set', async () => {
    usage = { ...base, rates: { whatsapp: 0.8, email: 0.1, call: 3, set: true }, totals: { whatsapp: 2000, email: 550, call: 40, total: 2590, cost_inr: 1835 } };
    render(<UsagePage />);
    expect(await screen.findByText('Oct 2026')).toBeTruthy();
    const rows = screen.getAllByRole('row').map((r) => r.textContent);
    expect(rows[1]).toContain('Oct 2026');
    expect(rows[2]).toContain('Sep 2026');
    expect(screen.getByText('Cost')).toBeTruthy();
    expect(screen.getByText('₹1,835')).toBeTruthy();
    expect(screen.getByText('1,200')).toBeTruthy();
  });

  it('without prices there is no cost column, and it says where to enter them', async () => {
    usage = { ...base, rates: { whatsapp: 0, email: 0, call: 0, set: false }, totals: { whatsapp: 2000, email: 550, call: 40, total: 2590, cost_inr: null } };
    render(<UsagePage />);
    expect(await screen.findByText(/enter the price of one message/)).toBeTruthy();
    expect(screen.queryByText('Cost')).toBeNull();
  });

  it('shows how much of the monthly limit is used, and says so plainly when it is close or passed', async () => {
    usage = { ...base, limit: { monthly: 1200, used_this_month: 1090, pct: 91, state: 'near' }, rates: { whatsapp: 0, email: 0, call: 0, set: false }, totals: { whatsapp: 2000, email: 550, call: 40, total: 2590, cost_inr: null } };
    render(<UsagePage />);
    expect(await screen.findByText(/close to the limit/)).toBeTruthy();
    expect(screen.getByText(/of 1,200 sent this month \(91%\)/)).toBeTruthy();
  });

  it('names months the way people say them', () => {
    expect(monthName('2026-10')).toBe('Oct 2026');
    expect(monthName('2026-01')).toBe('Jan 2026');
  });
});
