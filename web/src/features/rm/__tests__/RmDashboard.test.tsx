import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RmDashboard } from '../RmDashboard';

const call = (over: Record<string, unknown> = {}) => ({
  id: 'c1', rank: 1, external_ref: 'A1', name: 'Asha Devi', phone: '+919000000001', priority: 'urgent', daily_target_txns: 20, daily_target_inr: 500,
  potential_inr: 4000, reasons: ['Earnings below usual last month'], talk_points: ['Last month they earned ₹100; usually ₹500.'], opening_line: 'Namaste Asha ji', status: 'open', note: null, ...over,
});

const ROUTES: Record<string, unknown> = {
  '/rm/plan': {
    rm_name: 'Vandana', date: '2026-10-08', is_working_day: true, rest_reason: null, next_working_day: null, generated: true,
    target: { monthly_target_inr: 5000000, monthly_target_txns: 160000, mtd_txns: 900, est_mtd_inr: 27000, daily_target_txns: 7000, daily_target_inr: 200000, working_days_in_month: 26, working_days_left: 21, csp_count: 185, potential_inr: 9000 },
    summary: { total: 2, done: 0 }, calls: [call({ sheet_call: { status: 'Connected', call_type: 'Growth', count: 1, owner: 'Vandana', remarks: 'will do' } }), call({ id: 'c2', rank: 2, name: 'Bala Ram', priority: 'normal' })],
  },
  '/rm/history': {
    rm_name: 'Vandana',
    month: { label: '2026-10', total: 4, handled: 3, spoke: 2, will_do: 1, unreachable: 0, not_marked: 1 },
    days: [{ date: '2026-10-07', total: 2, handled: 2, spoke: 1, will_do: 1, unreachable: 0, not_marked: 0, calls: [
      { id: 'h1', external_ref: 'A1', name: 'Asha Devi', phone: null, priority: 'urgent', status: 'done', note: 'agreed to open early', reason: null },
    ] }],
  },
  '/rm/csps': {
    rm_name: 'Vandana', commission_month: 'Aug-26', activity_month: 'Oct-26',
    csps: [
      { external_ref: 'A1', name: 'Asha Devi', phone: null, earned_inr: 100, usual_inr: 500, earnings_status: 'degrow', declining_two_months: true, month_txns: 5, expected_txns: 20, pace_status: 'degrow', last_contact: { date: '2026-10-07', status: 'done', note: null } },
      { external_ref: 'B2', name: 'Bala Ram', phone: null, earned_inr: 500, usual_inr: 500, earnings_status: 'stable', declining_two_months: false, month_txns: 20, expected_txns: 20, pace_status: 'stable', last_contact: null },
    ],
  },
  '/rm/ask': {
    kind: 'csp', csp: { name: 'Gajender Singh', external_ref: '1A850247' },
    answer: [{ heading: 'Earnings', lines: ['In Aug-26 (the latest month SBI has posted) they earned ₹1,141; their usual is ₹5,682.'] }],
    suggestions: ['Gajender ka phone number'], data_note: 'Earnings are for the latest month SBI has posted.', facts: { commission: { month: 'Aug-26', earned: 1141, usual: 5682 } },
  },
  '/rm/csp': { external_ref: 'A1', name: 'Asha Devi', phone: null, history: [{ date: '2026-10-07', status: 'done', note: 'agreed to open early', priority: 'urgent', reason: null }] },
};

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
    if (init?.method === 'POST') return new Response(JSON.stringify(path === '/rm/ask' ? ROUTES['/rm/ask'] : { ok: true }), { status: 200 });
    return new Response(JSON.stringify(ROUTES[path] ?? {}), { status: 200 });
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('RmDashboard', () => {
  it('shows camps near other CSPs: today with a place to note results, and the next day to call about', async () => {
    const camp = (over: Record<string, unknown>) => ({ id: 'k1', external_ref: 'A1', csp_name: 'Asha Devi', phone: '+919000000001', camp_date: '2026-10-08', place: 'Rampur, 201009', near: 'Ram Store (Airtel Payments Bank)', km: 1.2, standing: 'weak', push: 'New accounts (PMJDY)', status: 'planned', accounts: null, enrolments: null, note: null, task: 'Camp today: call the CSP in the evening.', ...over });
    const saved = ROUTES['/rm/plan'];
    ROUTES['/rm/plan'] = { ...(saved as object), camps: { today: [camp({})], tomorrow: [camp({ id: 'k2', csp_name: 'Bala Ram', standing: 'strong', task: 'Camp on 09-10-2026: call the CSP today.' })] } };
    try {
      stubFetch();
      const user = userEvent.setup();
      render(<RmDashboard onSignOut={() => undefined} />);
      const card = await screen.findByTestId('rm-camps');
      const rows = within(card).getAllByTestId('rm-camp');
      expect(rows).toHaveLength(2);
      expect(within(rows[0]).getByText('needs customers')).toBeInTheDocument();
      expect(within(rows[1]).queryByRole('button', { name: 'Held' })).toBeNull();
      await user.type(within(rows[0]).getByLabelText('Accounts opened at the camp'), '6x');
      await user.click(within(rows[0]).getByRole('button', { name: 'Held' }));
      const post = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.find((c) => String(c[0]).endsWith('/rm/camp'));
      expect(JSON.parse((post![1] as RequestInit).body as string)).toMatchObject({ id: 'k1', status: 'done', accounts: 6, enrolments: null });
    } finally {
      ROUTES['/rm/plan'] = saved;
    }
  });


  it('Today shows the target and the calls with "Call first" on top; marking a call records it', async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<RmDashboard onSignOut={() => undefined} />);
    expect(await screen.findByTestId('rm-daily-target')).toHaveTextContent('7,000 transactions');
    const rows = screen.getAllByTestId('rm-call-row');
    expect(within(rows[0]).getByText('Call first')).toBeInTheDocument();
    await user.click(within(rows[0]).getByRole('button', { name: 'Spoke' }));
    const posts = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse((posts[0][1] as RequestInit).body as string)).toMatchObject({ id: 'c1', status: 'done' });
    expect(screen.getByPlaceholderText('What did they say? (optional)')).toBeInTheDocument();
  });

  it('marks the CSPs the Calling Sheet already shows as called today, and only those', async () => {
    stubFetch();
    render(<RmDashboard onSignOut={() => undefined} />);
    await screen.findByTestId('rm-daily-target');
    const rows = screen.getAllByTestId('rm-call-row');
    expect(within(rows[0]).getByTestId('rm-sheet-called')).toHaveTextContent('Called today — Connected by Vandana (“will do”)');
    expect(within(rows[1]).queryByTestId('rm-sheet-called')).toBeNull();
    expect(screen.getByText(/1 called \(from the Calling Sheet\)/)).toBeInTheDocument();
  });

  it('History shows the month tally and a past day with the note the RM recorded', async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<RmDashboard onSignOut={() => undefined} />);
    await screen.findByTestId('rm-daily-target');
    await user.click(screen.getByTestId('rm-tab-history'));
    expect(await screen.findByTestId('rm-month-summary')).toHaveTextContent('calls planned');
    await user.click(await screen.findByRole('button', { name: /Wed, 7 Oct|7 Oct/ }));
    expect(await screen.findByText('“agreed to open early”')).toBeInTheDocument();
  });

  it('My CSPs searches, filters to "Earning less", and opens one CSP\'s call history', async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<RmDashboard onSignOut={() => undefined} />);
    await screen.findByTestId('rm-daily-target');
    await user.click(screen.getByTestId('rm-tab-csps'));
    await screen.findByTestId('rm-csps');
    expect(screen.getByText('Bala Ram')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Earning less' }));
    expect(screen.queryByText('Bala Ram')).not.toBeInTheDocument();
    await user.click(screen.getByText('Asha Devi'));
    await waitFor(() => expect(screen.getByText('“agreed to open early”')).toBeInTheDocument());
  });

  it('Ask: a question typed in normal words goes to the server and the real-data answer and follow-up chips appear', async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<RmDashboard onSignOut={() => undefined} />);
    await screen.findByTestId('rm-daily-target');
    await user.click(screen.getByTestId('rm-tab-ask'));
    await user.type(screen.getByTestId('rm-ask-input'), 'Gajender Singh ki kamai kitni hai?');
    await user.click(screen.getByTestId('rm-ask-send'));
    const ans = await screen.findByTestId('rm-answer');
    expect(within(ans).getByText(/they earned ₹1,141/)).toBeInTheDocument();
    expect(within(ans).getByText('Gajender Singh · 1A850247')).toBeInTheDocument();
    expect(within(ans).getByText('Show the data behind this answer')).toBeInTheDocument();
    expect(within(ans).getByText(/"earned": 1141/)).toBeInTheDocument();
    const posts = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('/rm/ask'));
    expect(JSON.parse((posts[0][1] as RequestInit).body as string)).toMatchObject({ question: 'Gajender Singh ki kamai kitni hai?' });
    // a follow-up chip asks again and remembers which CSP we were talking about
    await user.click(within(ans).getByRole('button', { name: 'Gajender ka phone number' }));
    await waitFor(() => expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('/rm/ask'))).toHaveLength(2));
    const second = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('/rm/ask'))[1];
    expect(JSON.parse((second[1] as RequestInit).body as string)).toMatchObject({ last_ref: '1A850247' });
  });
});

describe('RmDashboard — beside each CSP', () => {
  it('shows the reminder, city, category, status, calls and slab on the right, and the details open from the name', async () => {
    const withCard = {
      ...ROUTES['/rm/plan'] as Record<string, unknown>,
    } as { calls: Array<Record<string, unknown>> };
    withCard.calls = [{
      ...(withCard.calls[0]),
      card: {
        city: 'Patna, Bihar', category: 'Rural', population: null, status: 'Inactive',
        calls: { this_month: 2, total: 5, last: { date: '2026-10-05', status: 'Connected', owner: 'Vandana', remarks: 'will do' }, marked_by_rm: 1 },
        reminder: { kind: 'follow_up', due: '2026-10-07', overdue: true, text: 'Follow up now — they promised to act when you spoke on 05/10/2026' },
        slab: { last_month: { month: 'September 2026', slab: 'Slab-2' }, this_month: { slab_now: 'No slab yet', target: 'Slab-3', counts: {}, distance: { already: false, text: 'Needs 3 more PMJJBY for Slab-3 (₹1,800)' } } },
        details: { month: 'October 2026', login_days: 9, transactions: 412, matm_transactions: null, inactivity_days: 4, last_login: '18/10/2026', total_balance: 125000, accounts: 40, phone: '9000000001', branch: 'SBI Patna', branch_email: null, ao: 'Anil', district_coordinator: 'Dev', priority: null, sheet_message: null, mATM: 'Yes', passbook_printer: 'No' },
      },
    }];
    (ROUTES['/rm/plan'] as { calls: unknown }).calls = withCard.calls;
    stubFetch();
    const user = userEvent.setup();
    render(<RmDashboard onSignOut={() => undefined} />);
    const side = await screen.findByTestId('rm-call-side');
    for (const piece of ['Patna, Bihar', 'Rural', 'Inactive', '2 this month · 5 in all', 'Slab-2', 'Needs 3 more PMJJBY for Slab-3']) expect(side.textContent).toContain(piece);
    expect(screen.getByTestId('rm-reminder').textContent).toContain('Follow up now');
    await user.click(screen.getByTestId('rm-name-link'));
    const modal = await screen.findByRole('dialog', { name: /in detail/ });
    expect(modal.textContent).toContain('Login days in October 2026');
    expect(modal.textContent).toContain('412');
    expect(modal.textContent).toContain('₹1,25,000');
    await user.click(within(modal).getByLabelText('Close'));
    expect(screen.queryByRole('dialog', { name: /in detail/ })).toBeNull();
  });
});
