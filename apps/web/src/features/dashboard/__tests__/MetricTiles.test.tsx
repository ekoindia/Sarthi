import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MetricTiles, overlay, type DayRow } from '../components/MetricTiles';
import { Fold } from '../components/Fold';

const day = (date: string, txns: number, over: Partial<DayRow> = {}): DayRow => ({ date, txns, gtv: txns * 100, pmjdy: 5, pmjjby: 2, pmsby: 3, apy: 1, passbook: 4, matm: 6, active_csps: 400, ...over });
// September has 30 days at 100 a day; October has run 5 days at 80 a day
const DAYS: DayRow[] = [
  ...Array.from({ length: 30 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, '0')}`, 100)),
  ...Array.from({ length: 5 }, (_, i) => day(`2026-10-${String(i + 1).padStart(2, '0')}`, 80, { pmjdy: 2 })),
];

describe('overlay', () => {
  it('lines this month up against last month by day of the month, as running totals or per day', () => {
    const run = overlay(DAYS, 'txns', '2026-10-05', true);
    expect(run.now.points).toEqual([{ x: 1, y: 80 }, { x: 2, y: 160 }, { x: 3, y: 240 }, { x: 4, y: 320 }, { x: 5, y: 400 }]);
    expect(run.before.points).toHaveLength(30);
    expect(run.before.points[4]).toEqual({ x: 5, y: 500 });
    expect([run.mtd, run.sameDays, run.prevTotal]).toEqual([400, 500, 3000]);
    const each = overlay(DAYS, 'txns', '2026-10-05', false);
    expect(each.now.points.map((p) => p.y)).toEqual([80, 80, 80, 80, 80]);
  });
});

describe('MetricTiles', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      const body = path === '/org/series' ? { available: true, as_of: '2026-10-05', days: DAYS } : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows each number as a tile with its change against the same days last month, and no chart until one is clicked', async () => {
    render(<MetricTiles businessId="tiles-1" />);
    const txns = await screen.findByTestId('tile-txns');
    expect(txns.textContent).toContain('Transactions');
    expect(txns.textContent).toContain('400');
    expect(txns.textContent).toContain('-20%');
    expect(within(screen.getByTestId('tile-pmjdy')).getByText(/-60%/)).toBeInTheDocument();
    expect(screen.queryByTestId('tile-chart')).toBeNull();
  });

  it('a click opens its chart with this month against last month, and a second click or Close hides it', async () => {
    render(<MetricTiles businessId="tiles-2" />);
    await userEvent.click(await screen.findByTestId('tile-txns'));
    const panel = screen.getByTestId('tile-chart');
    expect(within(panel).getByTestId('metric-chart')).toBeInTheDocument();
    expect(panel.textContent).toContain('October');
    expect(panel.textContent).toContain('September');
    expect(panel.textContent).toContain('Same days last month');
    expect(screen.getByTestId('tile-txns').getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(within(panel).getByRole('button', { name: 'Each day' }));
    expect(within(panel).getByRole('button', { name: 'Each day' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(within(panel).getByRole('button', { name: 'Close the chart' }));
    expect(screen.queryByTestId('tile-chart')).toBeNull();
  });
});

describe('Fold', () => {
  beforeEach(() => { try { localStorage.clear(); } catch { /* fine */ } });

  it('stays closed and builds nothing until clicked, then remembers that it was opened', async () => {
    const child = vi.fn(() => <div data-testid="inside">inside</div>);
    const Child = child;
    const { unmount } = render(<Fold id="t1" title="Usage and cost" hint="what it costs"><Child /></Fold>);
    expect(child).not.toHaveBeenCalled();
    expect(screen.queryByTestId('inside')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Usage and cost/ }));
    expect(screen.getByTestId('inside')).toBeInTheDocument();
    unmount();
    // browsers keep it; this test environment may not have working storage, in which case there is nothing to remember it in
    let stores = false;
    try { localStorage.setItem('probe', '1'); stores = localStorage.getItem('probe') === '1'; } catch { stores = false; }
    render(<Fold id="t1" title="Usage and cost"><Child /></Fold>);
    if (stores) expect(screen.getByTestId('inside')).toBeInTheDocument();
    else expect(screen.queryByTestId('inside')).toBeNull();
  });
});

describe('MetricTiles for one circle', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for that circle\'s figures only, does not ask for the whole-business commission projection, and builds the message and RM-call tiles from the circle\'s own numbers', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      const sends = Array.from({ length: 14 }, (_, i) => ({ date: `2026-10-${String(13 + i).padStart(2, '0')}`, whatsapp_sent: 30, whatsapp_failed: 1, email_sent: 10, email_failed: 0 }));
      const rm = Array.from({ length: 14 }, (_, i) => ({ date: `2026-10-${String(13 + i).padStart(2, '0')}`, planned: 6, worked: 2 }));
      const body = path === '/org/series' ? { available: true, as_of: '2026-10-05', circle: 'Delhi', days: DAYS, sends, rm } : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    render(<MetricTiles businessId="tiles-circle" circle="Delhi" />);
    const wa = await screen.findByTestId('tile-messages');
    expect(urls.some((u) => u.includes('/org/series') && u.includes('circle=Delhi'))).toBe(true);
    expect(urls.some((u) => u.includes('/agent/forecast'))).toBe(false);
    expect(screen.queryByTestId('tile-commission')).toBeNull();
    expect(wa.textContent).toContain('210');
    expect(screen.getByTestId('tile-rmcalls').textContent).toContain('14');
  });
});
