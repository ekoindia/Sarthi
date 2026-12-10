import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: 'b1', picker: null }) }));
import { HarnessPage } from '../HarnessPage';

const NOW = Date.parse('2026-10-26T08:00:00Z');
const store = (over: Record<string, unknown>) => ({
  cls: 'context', table: 'context_item', name: 'Context items', holds: 'One piece of information each.', by: 'Instructions and context refresh', kind: 'history', used: 'Everything an agent knows',
  rows: 69746, last_at: NOW - 12 * 60000, added_24h: 2113, present: true, breakdown: null, ...over,
});
const VIEW = {
  as_of: NOW,
  classes: {
    source: { name: 'Data coming in', note: 'Copies of what SBI says.' }, context: { name: 'Context the agents hold', note: 'What each agent knows.' },
    decision: { name: 'Decisions and their reasons', note: 'What the agents planned.' }, sent: { name: 'What went out', note: 'Every message.' },
    human: { name: 'What people told or changed', note: 'Instructions and feedback.' }, quality: { name: 'How well it worked', note: 'Evals.' },
  },
  layers: [
    { n: 1, name: 'Data in', what: 'Copies what SBI says.', reads: 'SBI database', saves: 'src tables', runs: 'daily', stores: [{ table: 'src_daily', name: 'SBI daily activity', rows: 63706 }] },
    { n: 3, name: 'Context flow', what: 'Passed down agent by agent.', reads: 'Instructions and signals', saves: 'Context items', runs: 'hourly', stores: [{ table: 'context_item', name: 'Context items', rows: 69746 }] },
  ],
  stores: [
    store({}),
    store({ cls: 'context', table: 'agent_input', name: 'Signals', kind: 'rolling', rows: 1700, added_24h: null, last_at: null, note: 'Replaced in place with the latest.', breakdown: [{ key: 'last_call', rows: 554 }, { key: 'growth_status', rows: 500 }] }),
    store({ cls: 'source', table: 'src_daily', name: 'SBI daily activity', kind: 'rebuilt', rows: 63706, last_at: '2026-10-25', added_24h: null }),
    store({ cls: 'human', table: 'agent_feedback', name: 'Feedback to the agent', rows: 14422, added_24h: 7728, last_at: NOW - 3 * 3600000 }),
    store({ cls: 'quality', table: 'ops_watchdog_run', name: 'Watchdog runs', present: false, rows: null, last_at: null, added_24h: null }),
  ],
  gaps: [
    { key: 'llm_call', title: 'No log of the model call itself', detail: 'The prompt, the model and its version, the tokens and the time taken are not stored.' },
    { key: 'human_edit', title: 'No record of a human editing a message', detail: 'There is no screen where a message is edited before it goes out.' },
  ],
  totals: { stores: 5, rows: 150000, history_stores: 3 },
  owners: [
    { key: 'target', give: "The business's monthly target (Rs per month)", goes_to: 'Monthly Plan agent', does: 'Splits it across CSPs by previous performance.', then: 'The RM call lists', see: "The CSP card: This month's plan", how_to_give: 'Settings: monthly commission goal', built: true, live: '554 CSPs planned for 2026-10, shares adding up to Rs 1,00,00,000' },
    { key: 'correction', give: 'A correction to a message before it goes out', goes_to: 'Nobody yet', does: 'There is no screen to edit a message.', then: '-', see: 'Harness: What is not saved yet', how_to_give: 'Not possible yet', built: false, live: 'No route' },
  ],
  knowledge: [{
    id: 'review-2026-09-29', title: 'SBI National BC Review, Aug-Sep 2026', kind: 'email', issued: '7 Oct 2026',
    from: 'SBI Financial Inclusion Department, forwarded by Abhishek Sinha on 9 Oct 2026',
    says: ['CSPs inactive for more than 7 days are followed up first.', 'Nominee incentive from 2 to 31 Oct.'],
    topics: [{ topic: 'inactive', because: 'SBI wants inactive CSPs followed up first' }, { topic: 'nominee', because: 'campaign' }],
    fed: { fed: true, topics: 4, last_fed_at: NOW - 20 * 60000 },
    effects: [
      { key: 'rm_inactive', where: 'RM daily plan', change: 'CSPs with no transaction for over 7 days are called first.', live: { count: 0, text: '0 of 150 calls on the 2026-10-26 plan carry the SBI inactivity reason. That plan was built before the feed, so this starts with the next plan.' } },
      { key: 'context', where: 'What every agent knows', change: 'All topics are carried down the hierarchy.', live: { count: 5724, text: '5,724 hand-downs to agents and 1,935 to product agents' } },
    ],
  }],
};

afterEach(() => vi.unstubAllGlobals());

describe('the Harness page', () => {
  it('states what is built, what is saved with live numbers and how each is kept, and what is not saved yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/harness') return new Response(JSON.stringify(VIEW), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    render(<HarnessPage />);
    const layers = await screen.findByTestId('harness-layers');
    expect(within(layers).getByTestId('layer-1').textContent).toContain('Data in');
    expect(within(layers).getByTestId('layer-3').textContent).toContain('Passed down agent by agent.');
    expect(within(layers).getByTestId('layer-3').textContent).toContain('Context items · 69,746');

    const saved = screen.getByTestId('harness-stores');
    expect(saved.textContent).toContain('counts are read from the database when this page opens');
    const ctx = within(screen.getByTestId('class-context')).getByRole('table').textContent ?? '';
    expect(ctx).toContain('69,746');
    expect(ctx).toContain('12 min ago');
    expect(ctx).toContain('2,113');
    expect(ctx).toContain('Replaced');
    expect(ctx).toContain('last_call · 554');
    expect(ctx).toContain('Used for: Everything an agent knows');
    expect(within(screen.getByTestId('class-source')).getByRole('table').textContent).toContain('2026-10-25');
    expect(within(screen.getByTestId('class-human')).getByRole('table').textContent).toContain('14,422');
    expect(within(screen.getByTestId('class-quality')).getByRole('table').textContent).toContain('not set up');

    const owners = screen.getByTestId('harness-owners');
    expect(within(owners).getByTestId('owner-target').textContent).toContain('Monthly Plan agent');
    expect(within(owners).getByTestId('owner-target').textContent).toContain('554 CSPs planned for 2026-10');
    expect(within(owners).getByTestId('owner-target').textContent).toContain('live');
    expect(within(owners).getByTestId('owner-correction').textContent).toContain('Nobody yet');
    expect(within(owners).getByTestId('owner-correction').textContent).toContain('not built');
    const doc = screen.getByTestId('doc-review-2026-09-29');
    const docText = doc.textContent ?? '';
    expect(docText).toContain('forwarded by Abhishek Sinha on 9 Oct 2026');
    expect(docText).toContain('Fed to TARA');
    expect(docText).toContain('4 topics, last fed 20 min ago');
    expect(docText).toContain('CSPs inactive for more than 7 days are followed up first.');
    expect(within(doc).getByText('not applied yet')).toBeTruthy();
    expect(docText).toContain('That plan was built before the feed, so this starts with the next plan.');
    expect(within(doc).getByText('applied')).toBeTruthy();
    expect(docText).toContain('5,724 hand-downs to agents and 1,935 to product agents');
    const gaps = screen.getByTestId('harness-gaps').textContent ?? '';
    expect(gaps).toContain('No log of the model call itself.');
    expect(gaps).toContain('No record of a human editing a message.');
  });

  it('says so when it cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'forbidden', message: 'This is for operators and business admins.' } }), { status: 403 })));
    render(<HarnessPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('operators and business admins');
  });
});
