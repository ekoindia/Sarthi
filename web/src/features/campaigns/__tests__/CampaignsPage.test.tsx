import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

let biz = 'c1';
vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: biz, picker: null }) }));
import { CampaignsPage } from '../CampaignsPage';

const CAMP = { id: 'k1', name: 'Delhi 4-day campaign', circle: 'Delhi', dates: ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'], channels: ['whatsapp', 'ai_call'], status: 'draft', targets: { apy: 1, pmjjby: 2, pmsby: 3 }, created_at: 1 };
const day = (date: string, state: string, ready: boolean, met: number | null) => ({ date, state, data_ready: ready, csps: 214, met_all: met, per_scheme: { apy: { target: 214, done: 120, credited: 110 }, pmjjby: { target: 428, done: 200, credited: 190 }, pmsby: { target: 642, done: 300, credited: 280 } }, messaged: 190, called: 150 });
const PROG = (status: string) => ({
  campaign: { ...CAMP, status }, as_of: '2026-10-29', csps: 214, headline: 'Through 2026-10-29: 31 of 214 CSPs met every target on the latest counted day (2026-10-29). APY 51.4% of target, PMJJBY 44.4% of target, PMSBY 43.6% of target.', day_no: 2, total_days: 4,
  days: [day('2026-10-28', 'past', true, 40), day('2026-10-29', 'today', true, 31), day('2026-10-30', 'upcoming', false, null), day('2026-10-31', 'upcoming', false, null)],
  totals: { apy: { label: 'APY', per_day: 1, target: 428, credited: 220, done: 240, pct: 51.4 }, pmjjby: { label: 'PMJJBY', per_day: 2, target: 856, credited: 380, done: 400, pct: 44.4 }, pmsby: { label: 'PMSBY', per_day: 3, target: 1284, credited: 560, done: 600, pct: 43.6 } },
  reach: { whatsapp_opted_in: 190, with_phone: 205, messaged_any: 180, called_any: 150, call_results: 0 },
  behind_count: 183, on_track: 31,
  behind: [{ code: 'DEL3', name: 'Csp DEL3', gap: 9, days_met: 0, done: { apy: 0, pmjjby: 0, pmsby: 0 }, need: { apy: 2, pmjjby: 4, pmsby: 6 }, reasons: ['Transacting (25) but sold no APY: needed 2.', 'The AI call was handed over but nothing has come back, so what the CSP said is not known.'] }],
  notes: ['Progress comes from the dashboard database, which has each day only the morning after.'],
});

let calls: Array<{ path: string; method: string; body?: unknown }> = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(String(url), 'http://x');
    const path = u.pathname.replace(/^.*\/api\/v1/, '');
    const method = (init?.method || 'GET').toUpperCase();
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const send = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (path === '/org/campaigns') return send({ campaigns: [CAMP] });
    if (path === '/org/campaign/circles') return send({ circles: [{ circle: 'Delhi', csps: 214, callable: 205 }, { circle: 'Patna', csps: 190, callable: 180 }] });
    if (path === '/org/campaign/preview') return send({ circle: 'Delhi', csps: 214, callable: 205, not_callable: 9, whatsapp_opted_in: 190, messaged_in_last_7_days: 188 });
    if (path === '/org/campaign' && method === 'GET') return send(PROG('draft'));
    if (path === '/org/campaign' && method === 'POST') return send({ campaign: CAMP, preview: {} }, 201);
    if (path === '/org/campaign/activate') return send({ campaign: { ...CAMP, status: 'active' }, ai_call_days: [{}, {}, {}, {}], ai_call_days_skipped: [] });
    return send({}, 404);
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('CampaignsPage', () => {
  it('is prefilled with Delhi, four days and APY 1, PMJJBY 2, PMSBY 3 a day, shows who it would reach, and saves only a draft', async () => {
    biz = 'c-form';
    render(<CampaignsPage />);
    const preview = await screen.findByTestId('cp-preview');
    expect(preview.textContent).toContain('Delhi has 214 active CSPs');
    expect(preview.textContent).toContain('205 can be phoned');
    expect(preview.textContent).toContain('190 opted in to WhatsApp');
    expect((screen.getByLabelText('APY per day') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('PMJJBY per day') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('PMSBY per day') as HTMLInputElement).value).toBe('3');
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    const post = calls.find((c) => c.method === 'POST' && c.path === '/org/campaign');
    expect(post?.body).toMatchObject({ circle: 'Delhi', days: 4, targets: { apy: 1, pmjjby: 2, pmsby: 3 }, channels: ['whatsapp', 'ai_call'] });
    expect(await screen.findByText(/Saved as a draft. Nothing has been sent or scheduled yet./)).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/org/campaign/activate')).toBe(false);
  });

  it('opens a campaign to its progress, scheme by scheme and day by day, and shows the specific reasons for a CSP that is behind on a click', async () => {
    biz = 'c-detail';
    render(<CampaignsPage />);
    await userEvent.click(await screen.findByTestId('campaign-k1'));
    const detail = await screen.findByTestId('cp-detail');
    expect(within(detail).getByTestId('cp-headline').textContent).toContain('31 of 214 CSPs met every target');
    expect(within(detail).getByTestId('cp-bars').textContent).toContain('51.4%');
    expect(within(detail).getByTestId('cp-days').textContent).toContain('40');
    expect(within(detail).getByTestId('cp-days').textContent).toContain('numbers arrive the morning after');
    expect(within(detail).getByTestId('cp-reach').textContent).toContain('AI call results back');
    expect(detail.textContent).toContain('nothing has come back');
    expect(screen.queryByTestId('reasons-DEL3')).toBeNull();
    await userEvent.click(screen.getByTestId('behind-DEL3'));
    expect(screen.getByTestId('reasons-DEL3').textContent).toContain('Transacting (25) but sold no APY');
  });

  it('starting a campaign asks first and says plainly that it will contact real CSPs; nothing is activated until confirmed', async () => {
    biz = 'c-start';
    render(<CampaignsPage />);
    await userEvent.click(await screen.findByTestId('campaign-k1'));
    await userEvent.click(await screen.findByRole('button', { name: 'Start this campaign' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('This will contact real CSPs');
    expect(dialog.textContent).toContain('28 Oct, 29 Oct, 30 Oct, 31 Oct');
    expect(calls.some((c) => c.path === '/org/campaign/activate')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not yet' }));
    expect(calls.some((c) => c.path === '/org/campaign/activate')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Start this campaign' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, start it' }));
    expect(calls.some((c) => c.path === '/org/campaign/activate' && (c.body as { id: string }).id === 'k1')).toBe(true);
    expect(await screen.findByText(/Started. The calls are scheduled/)).toBeInTheDocument();
  });
});
