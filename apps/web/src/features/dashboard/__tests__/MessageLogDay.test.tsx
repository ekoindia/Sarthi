import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SessionProvider } from '../../entities/session/SessionContext';
import { MessageLogPage } from '../MessageLogPage';

let urls: string[];
const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
const row = { id: 'nudge:n1', source: 'nudge', source_label: 'Ordinary nudge', channel: 'email', status: 'sent', to: 'a@x.in', recipient: { micro_entrepreneur_id: 'm', name: 'Sunita', external_ref: '1A1' }, about: null, subject: 'Is mahine ka update', preview: 'p', sent_at: '2026-10-19T06:00:00Z', error: null };

function respond(url: string) {
  urls.push(url);
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }], page: { next_cursor: null } });
  if (url.includes('/dashboard/message-log/')) {
    return ok({ id: 'nudge:n1', source: 'nudge', source_label: 'Ordinary nudge', channel: 'email', status: 'sent', sent_at: '2026-10-19T06:00:00Z', error: null, recipient: { micro_entrepreneur_id: 'm', name: 'Sunita', external_ref: '1A1', email: 'a@x.in', phone: null }, progress_since_sent: [], content: { subject: 'Is mahine ka update', text: 'Namaste Sunita ji, PMJJBY: 3 / 10 ho gaya.', exact: true } });
  }
  if (url.includes('/dashboard/message-log')) {
    return ok({ data: [row], summary: url.includes('date=today') ? { date: '2026-10-19', whatsapp: 1431, email: 280, failed: 5, total: 1711 } : null, page: { limit: 40, next_cursor: null, total_count: 1 } });
  }
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}
beforeEach(() => { urls = []; vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))); });
afterEach(() => vi.unstubAllGlobals());

const show = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <SessionProvider value={{ role: 'operator', userId: 'u1', businessId: null, userName: 'Op' } as never}>
      <MessageLogPage />
    </SessionProvider>
  </MemoryRouter>,
);

describe('Messages page opened from the Today tile', () => {
  it('asks only for that day, and says what the day was: totals by channel and failures', async () => {
    show('/messages?date=today');
    const banner = await screen.findByTestId('day-banner');
    expect(banner.textContent).toContain('Messages sent today');
    await waitFor(() => expect(screen.getByTestId('day-banner').textContent).toContain('1,711'));
    expect(banner.textContent).toContain('1,431');
    expect(banner.textContent).toContain('280');
    expect(banner.textContent).toContain('5');
    expect(urls.some((u) => u.includes('/dashboard/message-log') && u.includes('date=today'))).toBe(true);
  });

  it('"Show all days" removes the day filter', async () => {
    show('/messages?date=today');
    fireEvent.click(await screen.findByText('Show all days'));
    await waitFor(() => expect(screen.queryByTestId('day-banner')).toBeNull());
    await waitFor(() => expect(urls.filter((u) => u.includes('/dashboard/message-log?') || u.endsWith('/dashboard/message-log')).some((u) => !u.includes('date=today'))).toBe(true));
  });

  it('clicking a message shows exactly what was sent', async () => {
    show('/messages?date=today');
    fireEvent.click(await screen.findByText('Is mahine ka update'));
    const sent = await screen.findByTestId('sent-text');
    expect(sent.textContent).toContain('Namaste Sunita ji, PMJJBY: 3 / 10 ho gaya.');
    expect(sent.textContent).toContain('Is mahine ka update');
    expect(screen.getByText('The message that was sent')).toBeTruthy();
  });
});
