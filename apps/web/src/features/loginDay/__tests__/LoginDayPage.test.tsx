import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { LoginDayPage } from '../LoginDayPage';

let posted: Array<{ url: string; body: unknown }>;
let days: unknown[];

function respond(url: string, init?: RequestInit) {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (method === 'POST') posted.push({ url, body });
  const ok = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/login-day/circles')) return ok({ data: [{ circle: 'Patna', csps: 190, callable: 188 }, { circle: 'Delhi', csps: 36, callable: 36 }], default_schemes: 'PMJJBY aur PMSBY' });
  if (url.endsWith('/login-day/preview')) return ok({ circle: 'Patna', total: 190, callable: 188, skipped: 2, sample: [{ name: 'Abhay Bhatia', mobile: '98xxxxxx10', csp_code: '1A851673', branch_name: 'SBI Patna Main Branch' }], skipped_list: [] });
  if (/\/login-day\/[^/]+\/cancel$/.test(url)) return ok({ status: 'cancelled', note: 'Calls already handed to the voice platform cannot be recalled.' });
  if (/\/login-day\/call\/[^/]+$/.test(url)) return ok({ call: { id: 'r1', name: 'Abhay Bhatia', csp_code: '1A851673', status: 'queued' }, briefing: 'Earnings: In Sep they earned ₹4,200.\nLogins: Login days in Oct 2026: 7.', questions: [{ asked_at: 1, question: 'login kitne din', understood: true, answer: 'Logins: Login days in Oct 2026: 7.' }] });
  if (/\/login-day\/[^/]+\/calls$/.test(url)) return ok({ calls: [{ id: 'r1', questions: 1, csp_code: '1A851673', name: 'Abhay Bhatia', mobile: '9876543210', branch_name: 'SBI Patna Main Branch', call_id: 'LD-20261020-PATN-0001', status: 'queued', detail: null, batch_id: 'b' }] });
  if (url.endsWith('/login-day') && method === 'POST') return ok({ id: 'new' }, 201);
  if (url.includes('/login-day')) return ok({ data: days });
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}

beforeEach(() => {
  posted = [];
  days = [{ id: 'd1', circle: 'Chandigarh', login_date: '2030-10-20', call_date: '2030-10-19', scheme_text: 'PMJJBY aur PMSBY', status: 'scheduled', calls: {} }];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => respond(String(url), init)));
});
afterEach(() => vi.unstubAllGlobals());

describe('LoginDayPage', () => {
  it('shows the circles with how many CSPs can be phoned, and the planned login days', async () => {
    render(<LoginDayPage />);
    expect(await screen.findByText('Patna — 188 of 190 CSPs can be phoned')).toBeTruthy();
    expect(await screen.findByText('Chandigarh')).toBeTruthy();
    expect(screen.getByText('Waiting for the call day')).toBeTruthy();
  });

  it('previews who will be called (numbers masked) before scheduling', async () => {
    render(<LoginDayPage />);
    await screen.findByText('Patna — 188 of 190 CSPs can be phoned');
    fireEvent.change(screen.getByLabelText('Circle'), { target: { value: 'Patna' } });
    fireEvent.click(screen.getByText('Who will be called?'));
    const p = await screen.findByTestId('ld-preview');
    expect(p.textContent).toContain('188 CSPs in Patna will be phoned');
    expect(p.textContent).toContain('2 will not be');
    expect(p.textContent).toContain('98xxxxxx10');
    expect(posted.some((x) => x.url.endsWith('/login-day'))).toBe(false);
  });

  it('schedules with the circle, the login day, the call day (defaults to the login day) and the schemes', async () => {
    render(<LoginDayPage />);
    await screen.findByText('Patna — 188 of 190 CSPs can be phoned');
    expect((screen.getByText('Schedule the calls') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Circle'), { target: { value: 'Patna' } });
    fireEvent.change(screen.getByLabelText('Login day'), { target: { value: '2030-10-20' } });
    expect((screen.getByLabelText('Call day') as HTMLInputElement).value).toBe('2030-10-20');
    fireEvent.change(screen.getByLabelText('Schemes'), { target: { value: 'APY aur PMJDY' } });
    fireEvent.click(screen.getByText('Schedule the calls'));
    await waitFor(() => expect(posted.find((x) => x.url.endsWith('/login-day'))?.body).toEqual({ businessId: 'b1', circle: 'Patna', loginDate: '2030-10-20', callDate: '2030-10-20', schemeText: 'APY aur PMJDY' }));
    expect((await screen.findByTestId('ld-note')).textContent).toContain('Patna circle will be phoned on 2030-10-20');
  });

  it('can cancel a planned login day and see each call', async () => {
    render(<LoginDayPage />);
    fireEvent.click(await screen.findByText('Cancel'));
    await waitFor(() => expect(posted.some((x) => x.url.endsWith('/login-day/d1/cancel'))).toBe(true));
    fireEvent.click(await screen.findByText('See each call'));
    expect(await screen.findByText('LD-20261020-PATN-0001')).toBeTruthy();
    expect(screen.getByText('handed to the voice AI')).toBeTruthy();
  });

  it('"Prepare the list and call now" shows the real count, asks once, and then starts it for today', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<LoginDayPage />);
    await screen.findByText('Patna — 188 of 190 CSPs can be phoned');
    fireEvent.change(screen.getByLabelText('Circle'), { target: { value: 'Patna' } });
    fireEvent.click(screen.getByText('Prepare the list and call now'));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(String(confirm.mock.calls[0][0])).toContain('Phone 188 CSPs of Patna now');
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    await waitFor(() => expect(posted.find((x) => x.url.endsWith('/login-day'))?.body).toEqual({ businessId: 'b1', circle: 'Patna', loginDate: today, callDate: today, schemeText: '' }));
    expect((await screen.findByTestId('ld-note')).textContent).toContain('The list for Patna is ready (188 CSPs)');
    confirm.mockRestore();
  });

  it('saying no at the question starts nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<LoginDayPage />);
    await screen.findByText('Patna — 188 of 190 CSPs can be phoned');
    fireEvent.change(screen.getByLabelText('Circle'), { target: { value: 'Patna' } });
    fireEvent.click(screen.getByText('Prepare the list and call now'));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(posted.some((x) => x.url.endsWith('/login-day'))).toBe(false);
    confirm.mockRestore();
  });

  it('click a call to see exactly what the AI knows about that CSP and what it was asked', async () => {
    render(<LoginDayPage />);
    fireEvent.click(await screen.findByText('See each call'));
    expect((await screen.findByText(/asked 1/)).textContent).toContain('asked 1');
    fireEvent.click(await screen.findByLabelText('What the AI knows about Abhay Bhatia'));
    const d = await screen.findByTestId('ld-detail');
    expect(d.textContent).toContain('Login days in Oct 2026: 7.');
    expect(d.textContent).toContain('login kitne din');
  });

  describe('history', () => {
    const mixed = () => {
      days = [
        { id: 'd1', circle: 'Chandigarh', login_date: '2026-10-26', call_date: '2026-10-26', scheme_text: 'PMJJBY aur PMSBY', status: 'scheduled', calls: {} },
        { id: 'd2', circle: 'Patna', login_date: '2026-10-26', call_date: '2026-10-26', scheme_text: 'APY', status: 'done', calls: { queued: 189, skipped: 1 } },
        { id: 'd3', circle: 'MMTRO', login_date: '2026-10-22', call_date: '2026-10-22', scheme_text: 'PMJJBY aur PMSBY', status: 'cancelled', calls: { failed: 2 } },
      ];
    };

    it('keeps only what is live in front; done and cancelled login days are history, closed until it is clicked', async () => {
      mixed();
      render(<LoginDayPage />);
      const planned = await screen.findByTestId('ld-planned');
      expect(within(planned).getByText('Chandigarh')).toBeTruthy();
      expect(within(planned).queryByText('Patna')).toBeNull();
      expect(within(planned).queryByText('MMTRO')).toBeNull();
      const history = screen.getByTestId('ld-history');
      expect(history.textContent).toContain('2 past login days');
      expect(within(history).queryByText('Patna')).toBeNull();
      expect(screen.getByTestId('ld-history-toggle').getAttribute('aria-expanded')).toBe('false');

      fireEvent.click(screen.getByTestId('ld-history-toggle'));
      expect(screen.getByTestId('ld-history-toggle').getAttribute('aria-expanded')).toBe('true');
      expect(within(history).getByText('Patna')).toBeTruthy();
      expect(within(history).getByText('MMTRO')).toBeTruthy();
      expect(history.textContent).toContain('189 handed to the voice AI');
      expect(history.textContent).toContain('2 failed');
      expect(within(planned).queryByText('Patna')).toBeNull();

      fireEvent.click(screen.getByTestId('ld-history-toggle'));
      expect(within(history).queryByText('Patna')).toBeNull();
    });

    it('a past login day opens to its calls from inside History', async () => {
      mixed();
      render(<LoginDayPage />);
      await screen.findByTestId('ld-planned');
      fireEvent.click(screen.getByTestId('ld-history-toggle'));
      const patna = within(screen.getByTestId('ld-history')).getAllByTestId('ld-day').find((d) => d.textContent?.includes('Patna'))!;
      fireEvent.click(within(patna).getByText('See each call'));
      expect(await screen.findByText('LD-20261020-PATN-0001')).toBeTruthy();
    });

    it('with nothing live, the front list says so and points to History', async () => {
      days = [{ id: 'd2', circle: 'Patna', login_date: '2026-10-26', call_date: '2026-10-26', scheme_text: 'APY', status: 'done', calls: { queued: 189 } }];
      render(<LoginDayPage />);
      const planned = await screen.findByTestId('ld-planned');
      expect(planned.textContent).toContain('Nothing planned right now. Earlier login days are under History.');
    });

    it('a brand-new account with no days at all says there is nothing in History either', async () => {
      days = [];
      render(<LoginDayPage />);
      await screen.findByTestId('ld-planned');
      fireEvent.click(screen.getByTestId('ld-history-toggle'));
      expect(screen.getByTestId('ld-history').textContent).toContain('No past login days yet.');
      expect(screen.getByTestId('ld-planned').textContent).toContain('Nothing planned right now.');
    });
  });

  it('no longer carries the harness at the foot of the page: it has its own tab under Calls', async () => {
    render(<LoginDayPage />);
    await screen.findByTestId('ld-planned');
    expect(screen.queryByTestId('area-harness-login_day')).toBeNull();
  });
});
