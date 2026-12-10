import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ActivityPage, whenText } from '../ActivityPage';

let rows: unknown[];
const ok = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/activity')) return ok({ data: rows });
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

describe('ActivityPage', () => {
  it('lists what happened, who did it and when, in words', async () => {
    rows = [{ id: 'a1', who: 'sumit@eko.co.in', role: 'operator', action: 'login_day.start', summary: 'Started Login Day calls for Patna (188 CSPs, call day 2026-10-20)', at: Date.now() }];
    render(<ActivityPage />);
    expect(await screen.findByText(/Started Login Day calls for Patna/)).toBeTruthy();
    expect(screen.getByText(/sumit@eko.co.in · Operator · Today/)).toBeTruthy();
  });

  it('says plainly when nothing has happened yet', async () => {
    rows = [];
    render(<ActivityPage />);
    expect(await screen.findByText(/Nothing recorded yet/)).toBeTruthy();
  });

  it('writes times the way people say them, in India time', () => {
    const now = Date.parse('2026-10-19T08:00:00Z'); // 13:30 IST
    expect(whenText(Date.parse('2026-10-19T07:00:00Z'), now)).toBe('Today 12:30');
    expect(whenText(Date.parse('2026-10-18T05:00:00Z'), now)).toBe('Yesterday 10:30');
    expect(whenText(Date.parse('2026-10-10T05:00:00Z'), now)).toBe('10 Oct, 10:30');
  });
});
