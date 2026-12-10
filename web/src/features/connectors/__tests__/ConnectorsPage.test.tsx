import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConnectorsPage } from '../ConnectorsPage';

const NOW = Date.now();
const wa = { key: 'whatsapp', area: 'messages', name: 'WhatsApp sender', icon: '💬', channel: 'whatsapp', what: 'Sends the daily WhatsApp messages.', where: 'Rack sender', status: 'healthy', status_text: 'Working', why: 'The last run finished normally.', runs_at: 'Every day at 11:10 am', last_run_at: NOW - 2 * 3600e3, last_run: { status: 'completed', claimed: 900, sent: 900, failed: 3 }, today: { sent: 900, failed: 3 }, week: { runs: 7, sent: 5000, failed: 10 }, link: '/messages', link_label: 'See every message' };
const vox = { key: 'voxbot', area: 'calls', name: 'Voxbot — AI calling', icon: '🤖', channel: 'call', what: 'Places the Login Day phone calls.', where: 'Voxbot + rack sender', status: 'warning', status_text: 'Needs a look', why: '2 call(s) are due but the sender has not picked them up.', runs_at: 'Every 5 minutes, 9:00 am to 6:55 pm', last_run_at: null, last_run: null, today: { sent: 0, failed: 0 }, week: { runs: 2, sent: 0, failed: 0 }, extra: { waiting: 2, last_result_at: null }, link: '/login-day', link_label: 'Open Login Day' };
let area: 'messages' | 'calls';
const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } }));
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => (String(url).includes('/businesses') ? ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] }) : ok({ area, connectors: area === 'calls' ? [vox] : [wa] })))));
afterEach(() => vi.unstubAllGlobals());

describe('ConnectorsPage', () => {
  it('shows each message connector with its health, last run, today and week, and where to see the messages', async () => {
    area = 'messages';
    render(<MemoryRouter><ConnectorsPage area="messages" /></MemoryRouter>);
    const card = await screen.findByTestId('connector-whatsapp');
    expect(card.textContent).toContain('WhatsApp sender');
    expect(card.textContent).toContain('Working');
    expect(card.textContent).toContain('2 hr ago');
    expect(card.textContent).toContain('900');
    expect(card.textContent).toContain('3 failed');
    expect(card.textContent).toContain('Every day at 11:10 am');
    expect(screen.getByText(/See every message/).closest('a')?.getAttribute('href')).toBe('/messages');
    expect(screen.getByText(/To change how a connector works/)).toBeTruthy();
  });

  it('shows the AI-calling connector and what is waiting to be called', async () => {
    area = 'calls';
    render(<MemoryRouter><ConnectorsPage area="calls" /></MemoryRouter>);
    const card = await screen.findByTestId('connector-voxbot');
    expect(card.textContent).toContain('Needs a look');
    expect(card.textContent).toContain('not picked them up');
    expect(card.textContent).toContain('Waiting to be called');
    expect(card.textContent).toContain('never');
  });
});
