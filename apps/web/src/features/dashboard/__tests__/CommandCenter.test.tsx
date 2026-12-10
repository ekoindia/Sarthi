import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommandCenter, inrShort } from '../components/CommandCenter';

const growth = (over: Record<string, unknown> = {}) => ({
  month: 'Aug-26',
  months: ['Aug-26'],
  summary: { node_key: 'business', node_name: 'Whole business', revenue: 8266819, comparator: 7970485, growth_pct: 3.7, status: 'grow', rank_in_parent: null, child_count: 563, provisional: 0 },
  nodes: [],
  ...over,
});

const ROUTES: Record<string, (q: URLSearchParams) => unknown> = {
  '/agent/growth': (q) => {
    if (q.get('level') === 'rm') return growth({ nodes: [{ node_key: 'Vandana', node_name: 'Vandana', revenue: 4601622, comparator: 4400000, growth_pct: 4.5, status: 'grow', rank_in_parent: 1, child_count: 185, provisional: 0 }] });
    if (q.get('level') === 'circle') return growth({ nodes: [{ node_key: 'Patna', node_name: 'Patna', revenue: 4600525, comparator: 4400000, growth_pct: 4.3, status: 'grow', rank_in_parent: 1, child_count: 192, provisional: 0 }] });
    if (q.get('metric') === 'activity') return growth({ month: 'Oct-26', summary: { ...growth().summary, revenue: 42868, comparator: 50555, growth_pct: -15.2, status: 'degrow', provisional: 1 } });
    return growth();
  },
  '/agent/growth/escalations': () => ({ escalations: [{ id: 'e1', level: 'csp', node_name: 'Gajender Singh', rm_name: 'Amuda', ledger: { months: [{ month: 'Aug-26', revenue: 1141, baseline: 5682 }] } }] }),
  '/agent/rm-plan': () => ({
    date: '2026-10-07', is_working_day: true, rest_reason: null, last_run: { status: 'completed', finished_at: Date.now() },
    target: { business_target_inr: 10000000, latest_month: 'Aug-26', latest_inr: 8266819, gap_inr: 1733181, calls_planned: 150, calls_potential_inr: 399511, queue_count: 86, queue_potential_inr: 250000, reactivation_count: 15, reactivation_potential_inr: 12000, promised_followups: 7 },
    rms: [{ rm_name: 'Vandana', csp_count: 185, calls_planned: 55, calls_done: 11, spoke: 6, will_do: 3, unreachable: 2, monthly_target_inr: 5541304, daily_target_txns: 7009, daily_target_inr: 217198, working_days_left: 23,
      decisions: { considered: 185, selected: 50, on_pace: 30, recent_call: 64, recent_done: 0, over_capacity: 41 } }],
  }),
  '/agent/forecast': () => ({
    postmortem: {
      month: 'Aug-26', prev_month: 'Jul-26', actual_inr: 8263156, prev_inr: 8554329, change_inr: -291173, change_pct: -3.4, target_inr: 10000000, gap_inr: 1736844, pct_of_target: 82.6,
      down: [{ label: 'AEPS cash withdrawals (SBI customers)', now_inr: 2245361, prev_inr: 2388832, change_inr: -143471 }, { label: 'APY enrolments', now_inr: 0, prev_inr: 49500, change_inr: -49500 }],
      up: [{ label: 'Average balance commission', now_inr: 3062125, prev_inr: 2945948, change_inr: 116177 }],
      csps: { total: 527, fell: 275, rose: 239, falls_inr: 738487, gains_inr: 515347, under_2k: 114, under_5k: 170, top10pct_share: 36 },
      best_recent: { month: 'Jul-26', inr: 8554329 },
      worst: [{ code: '1A850179', name: 'Shahanshah', drop_inr: 57609 }],
    },
    business_target_inr: 10000000, latest_posted_month: 'Aug-26', band_pct: 4, marginal_inr_per_txn: 26, backtest: { month: 'Aug-26', from: 'Jul-26', predicted_inr: 8190010, actual_inr: 8263156, error_pct: -0.9 },
    accuracy: [],
    months: [
      { month: 'Sep-26', status: 'awaiting_actual', as_of: '2026-09-30', days_elapsed: 2, days_in_month: 30, accrued_inr: 8267687, projected_inr: 8267687, low_inr: 7937000, high_inr: 8598000, actual_inr: null, error_pct: null, frozen_estimate_inr: 8267687,
        series: [{ date: '2026-09-29', cum_txns: 290000, accrued_inr: 8000000, day_inr: 260000, projected_inr: 8267687 }, { date: '2026-09-30', cum_txns: 305965, accrued_inr: 8267687, day_inr: 267687, projected_inr: 8267687 }] },
      { month: 'Oct-26', status: 'running', as_of: '2026-10-06', days_elapsed: 2, days_in_month: 31, accrued_inr: 1500000, projected_inr: 7900000, low_inr: 7584000, high_inr: 8216000, actual_inr: null, error_pct: null, frozen_estimate_inr: null,
        series: [{ date: '2026-10-05', cum_txns: 40000, accrued_inr: 1000000, day_inr: 500000, projected_inr: 7800000 }, { date: '2026-10-06', cum_txns: 55890, accrued_inr: 1500000, day_inr: 500000, projected_inr: 7900000 }] },
    ],
  }),
  '/agent/opportunities': () => ({
    as_of: '2026-10-08', addressable_inr: 1900000, indicative_inr: 300000, realistic_inr: 200000,
    run_rate: { months: [{ month: 'Apr-26', total_inr: 7811956 }, { month: 'Aug-26', total_inr: 8269341 }], monthly_growth_pct: 1.5 },
    levers: [
      { lever_key: 'avg_balance_slab', title: 'Move CSPs to a higher average-balance slab', monthly_inr: 1733403, realistic_inr: 30000, realistic_note: 'In a normal month only about ₹30k gets added.', csp_count: 298, basis: 'sheet', how: '', detail: null, worked_by: { who: 'RM calls', note: 'Exact figure per CSP in the plan.' } },
      { lever_key: 'decline_recovery', title: 'Win back CSPs earning below their own usual', monthly_inr: 600000, realistic_inr: 170000, realistic_note: "28% of CSPs' shortfalls were gone the next month on their own.", csp_count: 160, basis: 'data', how: '', detail: null, worked_by: { who: 'RM calls', note: 'Biggest first.' } },
      { lever_key: 'matm_install', title: 'Install an mATM at CSPs that have none', monthly_inr: 93000, realistic_inr: 0, realistic_note: 'Needs hardware.', csp_count: 155, basis: 'indicative', how: '', detail: null, worked_by: { who: 'Business', note: 'Needs hardware.' } },
      { lever_key: 'product_losses', title: 'Where commission fell', monthly_inr: 270000, realistic_inr: 0, realistic_note: '', csp_count: 0, basis: 'diagnosis', how: '', detail: [{ product: 'AEPS ACQUIRER WITHDRAWAL', change_inr: -159129 }], worked_by: { who: 'Diagnosis', note: '' } },
    ],
  }),
  '/agent/month-pace': () => ({
    available: true, verdict: 'down', as_of: '2026-10-25', month: '2026-10', prev_month: '2026-09', days: 25,
    txns: { now: 254066, before: 262985, change_pct: -3.4 }, gtv: { now: 1965867532, before: 2004455027, change_pct: -1.9 },
    security: { now: 7549, before: 8432, change_pct: -10.5 },
    per_working_day: { now: 11000, before: 10900, change_pct: 0.9, working_days_now: 22, working_days_before: 24 }, active_csps: { now: 542, before: 543 },
    products: [{ key: 'pmjdy', label: 'Account opening (PMJDY)', security: false, now: 2390, before: 4430, change_pct: -46 }, { key: 'apy', label: 'APY', security: true, now: 770, before: 1053, change_pct: -26.9 }],
    reasons: [{ key: 'products_down', tone: 'bad', title: '2 products sold clearly less', detail: 'Account opening (PMJDY): 2,390 against 4,430 (-46%).' }, { key: 'dip_days_before', tone: 'mute', title: '1 dip day last month, which flatter this comparison', detail: '2026-09-04: no enrolment reported by any CSP.' }],
    note: 'TARA can show which days and where activity fell; it cannot know the cause.',
  }),
  '/agent/watchdog': () => ({ status: 'warning', watchdog_alive: true, last_run: { finished_at: Date.now(), checks_run: 10 }, open_findings: [{ id: 'f1', severity: 'warn', title: '200+ email nudge(s) failed in the last 24h' }] }),
};

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(String(url), 'http://x');
    const path = u.pathname.replace(/^.*\/api\/v1/, '');
    const body = ROUTES[path] ? ROUTES[path](u.searchParams) : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
  }));
}
let restoreForecast: (() => void) | null = null;
afterEach(() => { vi.unstubAllGlobals(); delete ROUTES['/commission']; if (restoreForecast) { restoreForecast(); restoreForecast = null; } });

describe('inrShort', () => {
  it('speaks lakh and crore', () => {
    expect(inrShort(8266819)).toBe('₹82.7 L');
    expect(inrShort(10000000)).toBe('₹1.00 Cr');
    expect(inrShort(4200)).toBe('₹4,200');
  });
});

const OUTLOOK = (over: Record<string, unknown> = {}) => ({
  current_month: 'Nov-26', target_inr: 10000000,
  starting: { month: 'Nov-26', estimate_inr: 8195001, low_inr: 7703301, high_inr: 8686701, gap_to_target_inr: 1804999, from: { month: 'Oct-26', stable_inr: 3948425, activity_inr: 4429533, calendar_weight_before: 28.375, calendar_weight_now: 27.203, ratio: 0.959 } },
  previous: {
    month: 'Oct-26',
    commission: { status: 'awaiting_actual', estimate_inr: 8377958, actual_inr: null, error_pct: null, actual_source: null, by_rm: [{ rm: 'Vandana', estimate_inr: 4568617, actual_inr: null, error_pct: null }, { rm: 'Shiwani', estimate_inr: 2383558, actual_inr: null, error_pct: null }] },
    summary: { previous_month: 'Sep-26', transactions: { value: 317103, change_pct: 3.6 }, plan: { done_pct: 81.1 }, schemes: [{ scheme: 'PMJDY', value: 2760, previous: 5113, change_pct: -46 }, { scheme: 'APY', value: 998, previous: 1230, change_pct: -18.9 }] },
  },
  ...over,
});

// the month that has begun has no day of data yet: the forecast knows no running month
const withoutRunning = () => { const base = ROUTES['/agent/forecast']; ROUTES['/agent/forecast'] = (q) => { const f = base(q) as { months: Array<{ status: string }> }; return { ...f, months: f.months.filter((m) => m.status !== 'running') }; }; return () => { ROUTES['/agent/forecast'] = base; }; };

describe('CommandCenter month rollover', () => {
  it('an older month that is still waiting for its sheet stays under the cards with its own upload, after the month has changed', async () => {
    ROUTES['/commission'] = () => OUTLOOK({ awaiting: [{ month: 'Sep-26', estimate_inr: 8270460 }] });
    stubFetch();
    render(<CommandCenter businessId="biz-roll-3" />);
    const old = await screen.findByTestId('cc-awaiting');
    expect(old.textContent).toContain("1 earlier month still waiting for SBI's sheet: September 2026");
    expect(old.textContent).toContain('₹82.7 L');
    expect(within(old).getByLabelText('Commission sheet for September 2026')).toBeInTheDocument();
  });

  it('when a month ends it moves left with its estimate (not the older month SBI last posted), and the month that has begun is on the right with its starting estimate', async () => {
    ROUTES['/commission'] = () => OUTLOOK();
    restoreForecast = withoutRunning();
    stubFetch();
    render(<CommandCenter businessId="biz-roll-1" />);
    const ended = within(await screen.findByTestId('cc-ended'));
    expect(ended.getAllByText('October 2026').length).toBeGreaterThan(0);
    expect(ended.getByText('Ended')).toBeInTheDocument();
    expect(ended.getAllByText('Estimate').length).toBeGreaterThan(0);
    expect(ended.getByTestId('cc-ended-value').textContent).toBe('₹83.8 L');
    expect(screen.queryByTestId('cc-closed')).toBeNull();
    expect(screen.getByTestId('cc-sheet-Oct-26')).toBeInTheDocument();
    expect(screen.getByLabelText('Commission sheet for October 2026')).toBeInTheDocument();
    const body = within(screen.getByTestId('cc-ended-body'));
    expect(body.getByText('Vandana')).toBeInTheDocument();
    expect(body.getByText('PMJDY')).toBeInTheDocument();
    expect(body.getAllByText(/46(.0)?%/).length).toBeGreaterThan(0);
    expect(body.getByText(/frozen when the month ended/)).toBeInTheDocument();
    expect(body.getByText(/317,103|3,17,103/)).toBeInTheDocument();
    expect(body.getByText(/Last real figure from SBI: August 2026/)).toBeInTheDocument();
    const start = within(screen.getByTestId('cc-starting'));
    expect(start.getByText('November 2026')).toBeInTheDocument();
    expect(start.getByText('Starting estimate')).toBeInTheDocument();
    expect(start.getByTestId('cc-starting-value').textContent).toBe('₹82.0 L');
    expect(screen.getByText(/No day of November 2026 is counted yet/)).toBeInTheDocument();

  });

  it('once the real sheet for the ended month is in, the card says Real figure and sets it beside the estimate', async () => {
    ROUTES['/commission'] = () => OUTLOOK({ previous: { month: 'Oct-26', commission: { status: 'posted', estimate_inr: 8377958, actual_inr: 8450000, error_pct: -0.86, actual_source: 'sheet' }, summary: null } });
    stubFetch();
    render(<CommandCenter businessId="biz-roll-2" />);
    const ended = within(await screen.findByTestId('cc-ended'));
    expect(ended.getByText('Real figure')).toBeInTheDocument();
    expect(ended.getByTestId('cc-ended-value').textContent).toBe('₹84.5 L');
    expect(screen.getByTestId('cc-ended-body').textContent).toContain('Real commission ₹84.5 L against our estimate ₹83.8 L: the estimate was 0.86% below the actual.');
    expect(screen.queryByTestId('cc-sheet-Oct-26')).toBeNull();
  });
});

describe('CommandCenter', () => {
  it('says plainly that we are doing less than last month, and a click lists every reason', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    const card = await screen.findByTestId('cc-pace');
    expect(card).toHaveTextContent('We are doing less than September 2026');
    expect(screen.getByTestId('cc-pace-txns')).toHaveTextContent('-3.4%');
    expect(screen.getByTestId('cc-pace-security')).toHaveTextContent('-10.5%');
    expect(screen.getByTestId('cc-pace-pmjdy')).toHaveTextContent('-46.0%');
    expect((card as HTMLDetailsElement).open).toBe(false); // the reasons are behind the click
    await userEvent.click(card.querySelector('summary') as HTMLElement);
    const reasons = within(screen.getByTestId('cc-pace-reasons'));
    expect(reasons.getByText('2 products sold clearly less')).toBeInTheDocument();
    expect(reasons.getByText(/no enrolment reported by any CSP/)).toBeInTheDocument();
  });

  it('asks for a business when none is chosen', () => {
    render(<CommandCenter businessId={undefined} />);
    expect(screen.getByText('Pick a business to see its command center.')).toBeInTheDocument();
  });

  it('shows the road to ₹1 crore, live pace, the RMs, what needs attention and the agents — all from live data', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    expect(await screen.findByTestId('command-center')).toBeInTheDocument();
    expect(screen.getByTestId('cc-posted')).toHaveTextContent('₹82.7 L');
    expect(screen.getByText('₹17.3 L short of ₹1 crore')).toBeInTheDocument();
    expect(screen.getByText(/Declining -15\.2% vs pace/)).toBeInTheDocument();
    const rm = within(screen.getByTestId('cc-rm'));
    expect(rm.getByText('Vandana')).toBeInTheDocument();
    expect(rm.getByText(/Calls 11\/55/)).toBeInTheDocument();
    expect(screen.getByText('Gajender Singh')).toBeInTheDocument();
    expect(screen.getByText('200+ email nudge(s) failed in the last 24h')).toBeInTheDocument();
  });

  it('shows the closed month as finished, with why it fell short, and the running month with its projection and how it is going', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    const closed = within(await screen.findByTestId('cc-closed'));
    expect(closed.getByText('Closed')).toBeInTheDocument();
    const why = within(closed.getByTestId('cc-why'));
    expect(why.getByText(/Why August 2026 fell short of ₹1 crore/)).toBeInTheDocument();
    expect(why.getByText(/August 2026 earned ₹2\.9 L less than July 2026 \(-3\.4%\)/)).toBeInTheDocument();
    expect(why.getByText(/The best recent month was July 2026 at ₹85\.5 L; August 2026 is ₹2\.9 L below it/)).toBeInTheDocument();
    expect(why.getByText(/Daily work shrank: AEPS cash withdrawals \(SBI customers\) ₹1\.4 L lower, APY enrolments ₹49,500 lower/)).toBeInTheDocument();
    expect(why.getByText(/275 of 527 CSPs earned less than in July 2026 \(₹7\.4 L lost\); 239 earned more \(₹5\.2 L gained\)/)).toBeInTheDocument();
    expect(why.getByText(/What held it up: Average balance commission ₹1\.2 L higher/)).toBeInTheDocument();
    expect(why.getByText(/170 CSPs \(32%\) earned under ₹5,000, while the top 10% earn 36% of all commission/)).toBeInTheDocument();
    const running = within(screen.getByTestId('cc-running'));
    expect(running.getByText('In progress')).toBeInTheDocument();
    expect(screen.getByTestId('cc-projected')).toHaveTextContent('₹79.0 L'); // October 2026 projected
    expect(running.getByText(/likely ₹75\.8 L to ₹82\.2 L/)).toBeInTheDocument();
    expect(running.getAllByText(/counted up to 6 October/).length).toBeGreaterThan(0);
    expect(running.getByText(/short of ₹1 crore on this projection/)).toBeInTheDocument();
    expect(running.getByText(/Declining -15\.2% vs pace/)).toBeInTheDocument();
  });

  it('the two month cards are small until clicked: one line each, and a click opens the reasons and the details', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    const closed = await screen.findByTestId('cc-closed');
    const running = screen.getByTestId('cc-running');
    expect(closed).not.toHaveAttribute('open');
    expect(running).not.toHaveAttribute('open');
    // the summary line already carries the headline figures
    expect(within(closed).getByTestId('cc-posted')).toHaveTextContent('₹82.7 L');
    expect(within(closed).getByText('₹17.3 L short of ₹1 crore')).toBeInTheDocument();
    expect(within(running).getByTestId('cc-projected')).toHaveTextContent('₹79.0 L');
    await userEvent.click(within(closed).getByText('Click to see why'));
    expect(closed).toHaveAttribute('open');
    expect(running).not.toHaveAttribute('open');
    await userEvent.click(within(running).getByText('Click for details'));
    expect(running).toHaveAttribute('open');
  });

  it('the sections the agent floor already covers are gone, and the day-by-day estimate is tucked away', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    await screen.findByTestId('command-center');
    expect(screen.queryByText('Agents working today')).toBeNull();
    expect(screen.queryByText(/^Circles$/)).toBeNull();
    expect(screen.getByText('Day-by-day estimate').closest('details')).not.toHaveAttribute('open');
  });

  it('tells the push to ₹1 crore realistically: ceiling beside realistic per lever, the landing, and an honest line', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    const push = within(await screen.findByTestId('cc-push'));
    expect(push.getByText(/How we are pushing to ₹1 crore — October 2026, realistically/)).toBeInTheDocument();
    // projected 79.0 L + realistic 2.0 L = 81.0 L; short of 1 crore by 19.0 L
    expect(push.getByTestId('cc-landing')).toHaveTextContent('₹81.0 L');
    expect(push.getByText('₹19.0 L short of ₹1 crore')).toBeInTheDocument();
    const slab = within(push.getByTestId('cc-lever-avg_balance_slab'));
    expect(slab.getByText('₹17.3 L')).toBeInTheDocument(); // on the table
    expect(slab.getByText('₹0.3 L'.replace('0.3 L', '30,000'))).toBeInTheDocument(); // realistic
    expect(slab.getByText("SBI's own figures")).toBeInTheDocument();
    expect(push.getByTestId('cc-lever-matm_install')).toHaveTextContent('Indicative ceiling');
    const honest = push.getByTestId('cc-honest');
    expect(honest).toHaveTextContent('Commission has grown about 1.5% a month');
    expect(honest).toHaveTextContent('a stretch, not a plan');
    expect(push.getByText(/Where commission fell last month/)).toBeInTheDocument();
  });

  it('shows the September estimate (month over, waiting for SBI), October counted day by day, and how the method was tested', async () => {
    stubFetch();
    render(<CommandCenter businessId="biz-1" />);
    const fc = await screen.findByTestId('cc-forecast');
    const sep = within(screen.getByTestId('cc-fc-Sep-26'));
    expect(sep.getByText('Month over — waiting for SBI')).toBeInTheDocument();
    expect(sep.getAllByText('₹82.7 L').length).toBeGreaterThan(0);
    const oct = within(screen.getByTestId('cc-fc-Oct-26'));
    expect(oct.getByText('Running — counted up to 6 October')).toBeInTheDocument();
    expect(oct.getAllByText('₹79.0 L').length).toBeGreaterThan(0);
    expect(oct.getByText(/₹21\.0 L short of ₹1\.00 Cr/)).toBeInTheDocument();
    expect(fc).not.toHaveTextContent('Tested on August 2026'); // the small print stays closed until asked for
    await userEvent.click(within(fc).getByRole('button', { name: /How is this worked out/ }));
    expect(fc).toHaveTextContent('Tested on August 2026: predicted from July 2026, off by 0.9%.');
    expect(fc).toHaveTextContent("When SBI's real figures appear");
  });

  it('shows dashes, not made-up numbers, when the data cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => '{}' }) as Response));
    render(<CommandCenter businessId="biz-1" />);
    expect(await screen.findByTestId('cc-posted')).toHaveTextContent('—');
  });
});
