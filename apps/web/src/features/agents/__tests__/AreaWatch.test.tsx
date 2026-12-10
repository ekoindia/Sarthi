import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AreaWatch, type Watch } from '../AreaWatch';

const WATCH: Watch = {
  available: true, today: '2026-10-30', csps: 542, weather_ready: true,
  last_run: { status: 'completed', started_at: Date.now() - 3600e3, finished_at: Date.now() - 3500e3, error: null },
  totals: { csps_with_weather_flag: 180, csps_with_significant_rain: 151 },
  states: [
    { state: 'Bihar', csps: 151, today: { flagged: { rain: 120, heavy_rain: 31 }, any: 151, max_rain_mm: 70.2, max_tmax: 28, min_tmin: 17, worst: [{ district: 'Patna', csps: 16, rain_mm: 70.2, tmax: 27, tmin: 18, flags: ['Heavy rain'] }] }, next: [{ date: '2026-10-31', any: 80, rain: 40 }, { date: '2026-11-01', any: 0, rain: 0 }, { date: '2026-11-02', any: 0, rain: 0 }] },
    { state: 'Haryana', csps: 86, today: { flagged: {}, any: 0, max_rain_mm: 0, max_tmax: 31, min_tmin: 14, worst: [] }, next: [] },
  ],
  alerts: [{ kind: 'sbi_strike', area: 'All India', status: 'announced', starts_on: '2026-11-02', ends_on: '2026-11-03', summary: 'SBI staff unions have announced a two day strike; branches may be shut.', source_url: 'https://aibea.in/circular-40', found_on: '2026-10-30' }],
};
const ok = (d: unknown) => Promise.resolve(new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }));
afterEach(() => vi.unstubAllGlobals());

describe('AreaWatch', () => {
  it('shows each SBI strike or outage with its dates and a link to the source, and the weather by state with the CSPs under each flag', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok(WATCH)));
    render(<AreaWatch businessId="aw-1" />);
    const news = await screen.findByTestId('aw-news');
    expect(news.textContent).toContain('SBI strike');
    expect(news.textContent).toContain('Announced');
    expect(news.textContent).toContain('2 Nov to 3 Nov');
    const link = within(news).getByRole('link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://aibea.in/circular-40');
    expect(link.getAttribute('rel')).toContain('noopener');
    const wx = screen.getByTestId('aw-weather');
    expect(wx.textContent).toContain('180');
    expect(wx.textContent).toContain('of 542 CSPs');
    expect(wx.textContent).toContain('Heavy rain · 31');
    expect(wx.textContent).toContain('Clear');
    expect(wx.textContent).toContain('70.2 mm');
  });

  it('a state opens to show its worst districts', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok(WATCH)));
    render(<AreaWatch businessId="aw-2" />);
    await screen.findByTestId('aw-weather');
    expect(screen.queryByText('Patna')).toBeNull();
    fireEvent.click(screen.getByTestId('aw-state-Bihar'));
    expect(screen.getByText('Patna')).toBeTruthy();
    expect(screen.getByText(/16 CSPs/)).toBeTruthy();
  });

  it('says so when no SBI strike was found, and when the first run has not happened', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok({ ...WATCH, alerts: [] })));
    const { unmount } = render(<AreaWatch businessId="aw-3" />);
    expect((await screen.findByTestId('aw-news')).textContent).toContain('None found for the next two weeks');
    unmount();
    vi.stubGlobal('fetch', vi.fn(() => ok({ available: false, reason: 'The first daily run has not happened yet, so there is nothing to show.' })));
    render(<AreaWatch businessId="aw-4" />);
    expect(await screen.findByText(/first daily run has not happened yet/)).toBeTruthy();
  });
});
