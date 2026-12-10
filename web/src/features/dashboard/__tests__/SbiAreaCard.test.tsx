import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SbiAreaCard } from '../components/SbiAreaCard';

const ok = (d: unknown) => Promise.resolve(new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }));
afterEach(() => vi.unstubAllGlobals());

const AREA = {
  available: true, today: '2026-11-11', csps: 544, weather_ready: true, last_run: { status: 'completed', finished_at: 1, alerts: 1, error: null },
  totals: { csps_with_weather_flag: 12, csps_with_significant_rain: 7 },
  states: [{ state: 'Bihar', csps: 120, today: { any: 7, max_rain_mm: 41.2, worst: [{ district: 'Gaya', csps: 7, rain_mm: 41.2, flags: ['Significant rain'] }] }, next: [{ date: '2026-11-12', any: 3, rain: 3 }] }],
  alerts: [{ kind: 'other', topic: 'policy', effect: 'Lower commission per cash withdrawal could cut earnings for CSPs that mostly do cash withdrawals.', direction: 'down', area: 'All India', status: 'confirmed', starts_on: '2026-11-01', ends_on: null, summary: 'SBI revised the cash withdrawal commission slab for BC kiosks.', source_url: 'https://example.com/policy', found_on: '2026-11-10' }, { kind: 'sbi_strike', area: 'Bihar', status: 'announced', starts_on: '2026-11-13', ends_on: '2026-11-13', summary: 'Bank unions announced a one-day strike.', source_url: 'https://example.com/strike', found_on: '2026-11-11' }],
};
const SBI = {
  fed: true, first_grading: '31 Oct', effective: '1 Oct', annexure_pending: true, nominee: { active: true, days_left: 12, until_label: '30 Nov', incentive_inr: 20, target_pct: 10 },
  live: { inactive: { total: 542, over7: 90, over30: 56, pct30: 10.3, max_pct: 5, data_through: '2026-11-10', stale: false } },
  schemes: [{ scheme: 'apy', name: 'APY', marks: 10, factor: 1, tara_target_this_month: 100, sbi_budget_sep: 500 }],
};
const stub = (area: unknown, sbi: unknown) => vi.stubGlobal('fetch', vi.fn((url: string) => {
  const p = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
  return p === '/area-watch' ? ok(area) : p === '/org/sbi' ? ok(sbi) : ok({});
}));

describe('SbiAreaCard on the daily dashboard', () => {
  it('shows the SBI news with its source, the weather and SBI\'s plans with where the business stands', async () => {
    stub(AREA, SBI);
    render(<SbiAreaCard businessId="b-sbi1" />);
    const news = await screen.findByTestId('sbi-news');
    expect(news.textContent).toContain('SBI strike · Bihar');
    expect(news.textContent).toContain('SBI rule or commission change · All India');
    expect(within(news).getAllByTestId('sbi-effect')[0].textContent).toContain('likely to lower activity');
    expect(news.textContent).toContain('Bank unions announced a one-day strike.');
    expect(within(news).getAllByText('Source').map((a) => a.getAttribute('href'))).toContain('https://example.com/strike');
    const wx = screen.getByTestId('sbi-weather');
    expect(wx.textContent).toContain('7 CSPs');
    expect(wx.textContent).toContain('Gaya, Bihar');
    expect(wx.textContent).toContain('called later in the list');
    const plans = screen.getByTestId('sbi-plans');
    expect(plans.textContent).toContain('56 of 542 (10.3%)');
    expect(plans.textContent).toContain('the RM plan calls them first');
    expect(plans.textContent).toContain('Annexure I');
  });

  it('says plainly when there is no SBI news and when the directives are not loaded', async () => {
    stub({ ...AREA, alerts: [], totals: { csps_with_weather_flag: 0, csps_with_significant_rain: 0 }, states: [] }, { ...SBI, fed: false });
    render(<SbiAreaCard businessId="b-sbi2" />);
    expect((await screen.findByTestId('sbi-news')).textContent).toContain('No SBI news that could affect CSPs found');
    expect(screen.getByTestId('sbi-weather').textContent).toContain('No district with significant rain');
    expect(screen.getByTestId('sbi-plans').textContent).toContain('have not been loaded');
  });
});

describe('SbiAreaCard compact rows', () => {
  it('shows each news item as one line that opens on a click, and still draws when the weather is not available', async () => {
    stub({ available: false, reason: 'The first daily run has not happened yet, so there is nothing to show.', alerts: AREA.alerts }, SBI);
    const { container } = render(<SbiAreaCard businessId="b-sbi3" />);
    const news = await screen.findByTestId('sbi-news');
    const items = news.querySelectorAll('li.cc-sbi-item > details');
    expect(items.length).toBe(2);
    expect(items[0].hasAttribute('open')).toBe(false);
    expect(items[0].querySelector('summary')?.textContent).toContain('SBI rule or commission change · All India');
    expect(items[0].querySelector('summary')?.textContent).not.toContain('SBI revised the cash withdrawal commission slab');
    await userEvent.click(items[0].querySelector('summary') as HTMLElement);
    expect(items[0].hasAttribute('open')).toBe(true);
    expect(screen.getByTestId('sbi-weather').textContent).toContain('nothing to show');
    expect(container.querySelector('[data-testid="cc-sbi-area"]')).not.toBeNull();
  });
});
