import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SchedulePage, inWords, agoWords } from '../SchedulePage';

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 1:30 pm India time
const item = (o: Record<string, unknown>) => ({ key: 'k', kind: 'plan', what: 'Thing', where: 'TARA', when_text: 'Every day at 11:35 am', enabled: true, link: '/growth', schedule: { type: 'daily' }, times: ['11:35'], last_run_at: NOW - 2 * 3600e3, next_run_at: NOW + 22 * 3600e3, ...o });
const data = {
  timezone: 'India time (IST)', now: NOW, source: { rack: 'rack' },
  upcoming: [{ key: 'rack_backup', what: 'Back up the database', kind: 'backup', at: NOW + 30 * 60000 }],
  items: [
    item({ key: 'rack_whatsapp', kind: 'whatsapp', what: 'Send today\'s WhatsApp messages to the partners', where: 'Rack server', when_text: 'Every day at 11:10 am', times: ['11:10'], link: '/messages' }),
    item({ key: 'growth', kind: 'plan', what: 'Score every partner: growing or slipping', times: ['11:35'] }),
    item({ key: 'rack_invites', kind: 'email', what: 'Send Workspace invitation emails as soon as they are queued', where: 'Rack server', when_text: 'Every 5 minutes, all day', schedule: { type: 'every' }, times: [], next_run_at: NOW + 3 * 60000 }),
    item({ key: 'sync:Manual one', kind: 'sync', what: 'Sync "Manual one" from the Google Sheet', when_text: 'Only when you press Run', enabled: false, schedule: { type: 'manual' }, times: [], next_run_at: null, last_run_at: null, business: 'SBI Kiosk' }),
  ],
};

const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => ok(data))));
afterEach(() => vi.unstubAllGlobals());
const show = () => render(<MemoryRouter><SchedulePage /></MemoryRouter>);

describe('SchedulePage', () => {
  it('shows everything on one page: next up, then set times in order, repeating, and off or manual', async () => {
    show();
    expect(await screen.findByText('Back up the database')).toBeTruthy();                  // next up
    expect(screen.getByText('2:00 pm')).toBeTruthy();                                        // in India time
    expect(screen.getByRole('region', { name: 'At set times each day' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Repeating through the day' })).toBeTruthy();
    const off = screen.getByRole('region', { name: 'Not on a clock yet' });
    expect(within(off).getByText('Off')).toBeTruthy();
    expect(within(off).getByText(/SBI Kiosk/)).toBeTruthy();
    // set times are in time order: WhatsApp 11:10 before the 11:35 scoring
    const set = screen.getByRole('region', { name: 'At set times each day' });
    const rows = within(set).getAllByRole('row').map((r) => r.textContent ?? '');
    expect(rows[1]).toContain('WhatsApp');
    expect(rows[2]).toContain('Score every partner');
    // where each runs, and a link to open it
    expect(within(set).getAllByText('Rack server').length).toBe(1);
    expect(screen.getByLabelText(/Open: Score every partner/).getAttribute('href')).toBe('/growth');
  });

  it('filters by kind', async () => {
    show();
    await screen.findByText('Back up the database');
    fireEvent.click(screen.getByRole('button', { name: 'WhatsApp' }));
    expect(screen.getByText(/Send today's WhatsApp messages/)).toBeTruthy();
    expect(screen.queryByText(/Score every partner/)).toBeNull();
    expect(screen.getByRole('button', { name: 'WhatsApp' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a failure is shown as a readable message', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok({ error: { message: 'The schedule is for operators and business admins.' } }, 403)));
    show();
    expect((await screen.findByRole('alert')).textContent).toMatch(/operators and business admins/);
  });

  it('says times in words', () => {
    expect(inWords(NOW + 30 * 60000, NOW)).toBe('in 30 min');
    expect(inWords(NOW + 3 * 3600e3, NOW)).toBe('in 3 hr');
    expect(inWords(null, NOW)).toBe('—');
    expect(agoWords(NOW - 5 * 60000, NOW)).toBe('5 min ago');
    expect(agoWords(NOW - 26 * 3600e3, NOW)).toBe('yesterday');
    expect(agoWords(null, NOW)).toBe('not yet');
  });
});

import { groupSyncs, groupUpcoming } from '../SchedulePage';

describe('Google Sheet syncs at the same time are one row', () => {
  const sheet = (n: string, times = ['10:10']) => item({ key: `sync:${n}`, kind: 'sync', what: `Sync "${n}" from the Google Sheet`, business: 'SBI Kiosk', times });
  it('groups three sheets at 10:10 into one row that lists them, and leaves a lone sheet alone', () => {
    const rows = groupSyncs([sheet('APY') as never, sheet('PMJDY') as never, sheet('mATM') as never, sheet('Late', ['18:00']) as never, item({ key: 'growth' }) as never]);
    expect(rows.map((r) => r.what)).toEqual(['Sync 3 Google Sheets into TARA', 'Sync "Late" from the Google Sheet', 'Thing']);
    expect(rows[0].children?.length).toBe(3);
  });
  it('groups the Next-up cards the same way', () => {
    const at = NOW + 3600e3;
    const cards = groupUpcoming([{ key: 'sync:A', what: 'x', kind: 'sync', at }, { key: 'sync:B', what: 'y', kind: 'sync', at }, { key: 'rack_backup', what: 'Back up', kind: 'backup', at: at + 1 }]);
    expect(cards.map((c) => c.what)).toEqual(['Sync 2 Google Sheets into TARA', 'Back up']);
  });
});
