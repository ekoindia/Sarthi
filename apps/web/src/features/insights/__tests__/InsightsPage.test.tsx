import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

let biz = 'i1';
vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: biz, picker: null }) }));
import { InsightsPage } from '../InsightsPage';

const sc = (key: string, title: string, severity: string, effect: string, count: number, means = 'It means something.') => ({ key, title, severity, effect, effect_words: effect === 'raise' ? 'Pushes it' : effect === 'lower' ? 'Steps back' : 'Needs a person', means, count, csps: count, share_pct: count, asks: count });
const INSIGHTS = {
  available: true, as_of: Date.now() - 3 * 3600e3, diagnoses: 120, csps_reviewed: 40, summary: { push: 30, step_back: 12, needs_person: 8, nothing: 70 },
  scenarios: [sc('quiet_not_working', 'Has stopped transacting', 'high', 'raise', 9, 'No transaction for five or more working days.'), sc('terminal_down', 'Terminal is down', 'high', 'lower', 0), sc('payment_trouble', 'Commission payment problem', 'medium', 'none', 8), sc('on_track', 'On track', 'low', 'none', 70)],
};
const EXAMPLES = [{ code: '1A1', name: 'Quiet Anil', product: 'PMSBY', severity: 'high', assessment: 'Has not transacted for 6 working days. Needs a call before it counts as inactive.', evidence: ['No transaction for 6 working days (last on 2026-10-17).', '110 transactions the week before that.'], also: ['payment_trouble'], recommendation: 'Raise this goal to high priority: no transaction for 6 working days, so reach this CSP today.', at: Date.now() }];

afterEach(() => vi.unstubAllGlobals());
const stub = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const u = String(url); const path = u.replace(/^.*\/api\/v1/, '').split('?')[0];
  if (path !== '/org/insights') return new Response('{}', { status: 404 });
  return new Response(JSON.stringify(u.includes('scenario=') ? { ...INSIGHTS, examples: EXAMPLES } : body), { status: 200 });
}));

describe('InsightsPage', () => {
  it('lists every situation with its count and what it asks for, and a click shows the CSPs in it with the numbers each was judged on', async () => {
    biz = 'i-a'; stub(INSIGHTS);
    render(<InsightsPage />);
    const strip = await screen.findByTestId('in-summary');
    expect(strip.textContent).toContain('40');
    expect(strip.textContent).toContain('120 schemes judged');
    expect(screen.getByTestId('scenario-quiet_not_working').textContent).toContain('Has stopped transacting');
    expect(screen.getByTestId('scenario-quiet_not_working').textContent).toContain('Pushes it');
    expect(screen.getByTestId('scenario-terminal_down').textContent).toContain('Steps back');
    expect(screen.getByTestId('scenario-payment_trouble').textContent).toContain('Needs a person');
    expect(screen.queryByTestId('in-detail')).toBeNull();
    await userEvent.click(screen.getByTestId('scenario-quiet_not_working'));
    const detail = await screen.findByTestId('in-detail');
    const row = await within(detail).findByTestId('example-1A1');
    expect(row.textContent).toContain('Quiet Anil');
    expect(row.textContent).toContain('No transaction for 6 working days (last on 2026-10-17).');
    expect(row.textContent).toContain('Also: Commission payment problem');
    expect(row.textContent).toContain('Raise this goal to high priority');
  });

  it('says plainly when it is a preview worked out now and not yet written and applied by the daily review', async () => {
    biz = 'i-d'; stub({ ...INSIGHTS, preview: true });
    render(<InsightsPage />);
    const note = await screen.findByTestId('in-preview');
    expect(note.textContent).toContain('Nothing here has been applied to any plan yet');
  });

  it('can be narrowed to the situations that push, ease off or need a person', async () => {
    biz = 'i-b'; stub(INSIGHTS);
    render(<InsightsPage />);
    await screen.findByTestId('in-summary');
    await userEvent.click(screen.getByRole('button', { name: 'Needs a person' }));
    expect(screen.queryByTestId('scenario-quiet_not_working')).toBeNull();
    expect(screen.getByTestId('scenario-payment_trouble')).toBeInTheDocument();
    expect(screen.getByTestId('scenario-on_track')).toBeInTheDocument();
  });

  it('says so when the review has not written anything yet', async () => {
    biz = 'i-c'; stub({ available: false, as_of: null, diagnoses: 0, csps_reviewed: 0, summary: { push: 0, step_back: 0, needs_person: 0, nothing: 0 }, scenarios: [] });
    render(<InsightsPage />);
    expect(await screen.findByText(/has not written any findings yet/)).toBeInTheDocument();
  });
});
