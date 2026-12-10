import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TodayPage, inrShort } from '../TodayPage';

let today: unknown;

const ok = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/today')) return ok(today);
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}

const base = {
  business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19',
  waiting: { proposals: 2, findings: [], login_day_calls: 0, rm_calls_open: 12, nudges_today: { sent: 40, planned: 5 } },
  actions: [{ key: 'approve', severity: 'decision', title: '2 proposals waiting for your approval', detail: 'Nothing happens until you approve.', link: '/workspace' }],
  recent_agent_notes: [],
  sent_today: { whatsapp: 993, email: 280, failed: 5, total: 1273, waiting: 21 },
  week: { from: '2026-10-13', to: '2026-10-19', messages_total: 120, messages_by_day: ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19'].map((date, i) => ({ date, messages: i === 6 ? 60 : i * 10 })), calls_handed_over: 7, decisions_made: 3, opt_outs: 1, commission_earned_inr: 1200000 },
};

beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

const show = () => render(<MemoryRouter><TodayPage /></MemoryRouter>);

describe('TodayPage', () => {
  it('says how the month is going in plain words and what to do first, with a link to do it', async () => {
    today = { ...base, month: { available: true, label: 'Oct 2026', target_inr: 1e7, accrued_inr: 4.5e6, projected_inr: 8.5e6, gap_inr: 1.5e6, pct_of_target: 85, pct_accrued: 45, days_in_month: 31, day_of_month: 19, status: 'behind', how: ['Earned so far: commission accrued up to 2026-10-18 (the latest daily update).'], headline: 'Heading for ₹85.0 lakh against the ₹1.00 crore goal — ₹15.0 lakh short at this pace.' } };
    show();
    expect(await screen.findByText(/15\.0 lakh short/)).toBeTruthy();
    expect(screen.getAllByText('Behind').length).toBeGreaterThan(0);
    expect(screen.queryByText(/latest daily update/)).toBeNull(); // closed until asked for
    fireEvent.click(screen.getByRole('button', { name: /How is this worked out/ }));
    expect(screen.getByText(/latest daily update/)).toBeTruthy();
    expect(screen.getAllByText('still to find').length).toBeGreaterThan(0);
    const link = screen.getByRole('link', { name: /2 proposals waiting/ });
    expect(link.getAttribute('href')).toBe('/workspace');
    const tile = screen.getByTestId('tile-sent');
    expect(tile.textContent).toContain('1,273');
    expect(tile.textContent).toContain('993 WhatsApp');
    expect(tile.textContent).toContain('280 email');
    expect(tile.textContent).toContain('5 failed');
    expect(tile.textContent).toContain('21 waiting');
    expect(tile.getAttribute('href')).toBe('/messages?date=today'); // click through to today's messages
    expect(screen.getByTestId('tile-approval').getAttribute('href')).toBe('/workspace');
    expect(screen.getByTestId('tile-rm').getAttribute('href')).toBe('/rm-plan');
    expect(screen.getByTestId('tile-login-day').getAttribute('href')).toBe('/login-day');
    expect(screen.getByTestId('tile-problems').getAttribute('href')).toBe('/watchdog');
    // this week
    expect(screen.getByRole('img', { name: /Messages sent each day: 2026-10-13 0/ })).toBeTruthy();
    expect(screen.getByText('calls handed to the voice AI')).toBeTruthy();
    expect(screen.getByText('₹12.0 lakh')).toBeTruthy();
  });

  it('the period dropdown asks the server for 14 or 30 days, and the channel dropdown narrows the chart', async () => {
    today = { ...base, month: { available: false, label: null, target_inr: 1e7, days_in_month: 31, day_of_month: 19 } };
    show();
    await screen.findByLabelText('Period');
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '30' } });
    await vi.waitFor(() => expect((fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.some((c) => String(c[0]).includes('days=30'))).toBe(true));
    fireEvent.change(screen.getByLabelText('Channel'), { target: { value: 'email' } });
    expect(screen.getByText('Email')).toBeTruthy();
  });

  it('the theme button switches between dark and light', async () => {
    today = { ...base, month: { available: false, label: null, target_inr: 1e7, days_in_month: 31, day_of_month: 19 } };
    show();
    const btn = await screen.findByLabelText('Switch to dark theme');
    expect(screen.getByTestId('today-page').className).toContain('cd-light');
    fireEvent.click(btn);
    expect(screen.getByTestId('today-page').className).toContain('cd-dark');
  });

  it('when the month has no numbers yet it says so instead of showing zeros', async () => {
    today = { ...base, actions: [], month: { available: false, label: null, target_inr: 1e7, days_in_month: 31, day_of_month: 19 } };
    show();
    expect(await screen.findByText(/numbers are not in yet/)).toBeTruthy();
    expect(screen.getByText(/Nothing needs you right now/)).toBeTruthy();
  });

  it('a failure is shown as a readable message', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (String(url).includes('/today') ? ok({ error: { message: 'Name a businessId.' } }, 400) : respond(String(url)))));
    show();
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('formats rupees the Indian way', () => {
    expect(inrShort(1.5e7)).toBe('₹1.50 cr');
    expect(inrShort(8.5e6)).toBe('₹85.0 lakh');
    expect(inrShort(4200)).toBe('₹4,200');
  });
});
