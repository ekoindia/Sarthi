import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { AreaHarness } from '../AreaHarness';

const NOW = Date.parse('2026-10-26T10:00:00Z');
const VIEW = {
  key: 'login_day', title: 'Login Day calls', intro: 'The voice AI phones every CSP of a circle on its call day about its login day.', as_of: NOW,
  layers: [
    { n: 1, name: 'Plan a login day', what: 'An operator picks a circle, the login date and the call date.', reads: 'The Calling Sheet', saves: 'One login day', runs: 'When it is scheduled', stores: [{ table: 'login_day', name: 'Login days planned', rows: 6 }] },
    { n: 3, name: 'Brief the AI', what: 'A plain-text picture of that CSP is written from live data.', reads: 'The CSP\'s own data', saves: 'The briefing', runs: 'Just before the call', stores: [{ table: 'login_day_call', name: 'Login Day calls', rows: 560 }] },
  ],
  stores: [
    { cls: 'decision', table: 'login_day', name: 'Login days planned', holds: 'Each login day an operator planned.', by: 'The Login Day screen', kind: 'history', used: 'The list of planned and past login days', rows: 6, last_at: NOW - 30 * 60000, added_24h: 2, present: true },
    { cls: 'sent', table: 'login_day_call', name: 'Login Day calls', holds: 'One row per CSP phoned.', by: 'The Login Day job', kind: 'history', used: 'See each call', rows: 560, last_at: NOW - 3 * 3600000, added_24h: 190, present: true },
  ],
  gaps: [{ key: 'outcome', title: 'What the CSP said or agreed to is not saved as an outcome', detail: 'The raw result is kept but not read into fields.' }],
};

afterEach(() => vi.unstubAllGlobals());

describe('AreaHarness', () => {
  it('shows, on the feature\'s own screen, what is built, what it saves with live numbers, and what is not saved yet', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify(VIEW), { status: 200 });
    }));
    render(<AreaHarness businessId="b1" area="login_day" />);
    const card = await screen.findByTestId('area-harness-login_day');
    const text = card.textContent ?? '';
    expect(asked[0]).toContain('/org/harness');
    expect(asked[0]).toContain('area=login_day');
    expect(text).toContain('Harness and telemetry: Login Day calls');
    expect(within(card).getByTestId('area-layer-1').textContent).toContain('Plan a login day');
    expect(within(card).getByTestId('area-layer-3').textContent).toContain('Login Day calls · 560');
    const store = within(card).getByTestId('area-store-login_day_call').textContent ?? '';
    expect(store).toContain('560');
    expect(store).toContain('3 h ago');
    expect(store).toContain('190');
    expect(store).toContain('History');
    expect(text).toContain('What the CSP said or agreed to is not saved as an outcome.');
    expect(text).toContain('under Agents, Harness');
  });

  it('stays hidden when the person has no access to it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No.' } }), { status: 403 })));
    render(<AreaHarness businessId="b1" area="rm_calls" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('area-harness-rm_calls')).toBeNull();
  });
});
