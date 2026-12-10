import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: 'b1', picker: null }) }));
import { FeedAgentPage } from '../FeedAgentPage';

const csp = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, code: `1A${id}`, name, has_phone: true, rm: 'Amuda', branch: 'PANCHRUKHI', branch_code: '3241', rbo: 'Ambala', lho: 'Chandigarh', ...over,
});
const HIER = { rms: [{ rm: 'Amuda', csp_count: 3, csps: [csp('1', 'Abhay'), csp('2', 'Bala'), csp('3', 'Chand', { rbo: null, lho: 'Patna', branch: 'SAHARSA', branch_code: '77' })] }] };
const VIEW = (id: string) => ({
  csp: { id, code: `1A${id}`, name: id === '1' ? 'Abhay' : 'Bala', rm: 'Amuda', branch: 'PANCHRUKHI', branch_code: '3241', district: null, state: null, rbo: 'Ambala', lho: 'Chandigarh', lho_inferred: false },
  upper: [
    { key: 'lho:Chandigarh', level: 'LHO', label: 'LHO Agent', name: 'Chandigarh', covers: 2, messages: 0, note: null },
    { key: 'rbo:Ambala', level: 'RBO', label: 'RBO Agent', name: 'Ambala', covers: 2, messages: 0, note: null },
    { key: 'branch:3241', level: 'Branch', label: 'Branch Agent', name: 'PANCHRUKHI', covers: 2, messages: 0, note: null },
    { key: 'rm:Amuda', level: 'RM', label: 'RM Agent', name: 'Amuda', covers: 3, messages: 0, note: null },
  ],
  agents: [
    { key: 'planner:pmjdy', kind: 'product', label: 'PMJDY Agent', table: 'agent_plan', headline: '1 / 8', detail: 'this month', messages: 0 },
    { key: 'focus', kind: 'focus', label: 'CSP Focus Agent', table: 'csp_focus_plan', headline: 'Pushing PMJDY', detail: '', messages: 0 },
    { key: 'sender', kind: 'sender', label: 'Nudge Sender', table: 'nudge', headline: 'sent', detail: '', messages: 0 },
    { key: 'insights', kind: 'insights', label: 'Insights Agent', table: 'agent_insight_run', headline: 'applied', detail: '', messages: 0 },
  ],
});

function stub() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    calls.push(u);
    const path = u.replace(/^.*\/api\/v1/, '').split('?')[0];
    if (path === '/agent/feed/hierarchy') return new Response(JSON.stringify(HIER), { status: 200 });
    if (path === '/agent/feed/csp') return new Response(JSON.stringify(VIEW(new URL(u, 'http://x').searchParams.get('meId') || '1')), { status: 200 });
    if (path === '/agent/feed/messages') return new Response(JSON.stringify({ total: 2, sent: 1, items: [
      { id: 'n2', kind: 'nudge', channel: 'whatsapp', shape: 'slab_push', template: 'tara_slab_push_v1', version: 'v1', status: 'planned', sent: false, withheld_reason: null, date: '2026-10-07', at: 2, text: 'Slab-2 ke liye 3 PMJJBY' },
      { id: 'n1', kind: 'nudge', channel: 'whatsapp', shape: 'target_gap_short', template: 'tara_target_gap_v1', version: 'v1', status: 'included_in_export', sent: true, withheld_reason: null, date: '2026-10-06', at: 1, text: 'Namaste Asha ji, PMJDY 2 baaki' + String.fromCharCode(10, 10) + 'Aaj hi karein' },
    ] }), { status: 200 });
    if (path === '/agent/eval') {
      const level = new URL(u, 'http://x').searchParams.get('level') || 'lho';
      const node = (key: string, name: string, matured: number, acted: number, lift: number) => ({ level, key, name, parent: null, csps: 2, sent: matured + 1, failed: 0, matured, acted, acted_rate: Math.round((acted / matured) * 1000) / 10, baseline_rate: 30, lift });
      const nodes = level === 'lho' ? [node('Chandigarh', 'Chandigarh', 10, 5, 20)] : level === 'rbo' ? [node('Chandigarh|Ambala', 'Ambala', 10, 5, 20)] : level === 'branch' ? [node('Chandigarh|Ambala|3241', 'PANCHRUKHI', 4, 1, -5)] : level === 'csp' ? [node('1A1', 'Abhay', 2, 1, 10)] : [];
      return new Response(JSON.stringify({ as_of: '2026-10-20', nodes, business: { ...node('all', 'All CSPs', 40, 16, 10), level: 'business' }, versions: [], last_run: { status: 'completed', finished_at: 1, duration_ms: 5, csps: 3, messages: 41 } }), { status: 200 });
    }
    if (path === '/agent/feed/effect') {
      const e = (matured: number, acted: number, lift: number | null, events: unknown[] = []) => ({ what: 'Judged on its own work.', sent: matured + 1, failed: 0, matured, acted, acted_rate: matured ? Math.round((acted / matured) * 1000) / 10 : null, baseline_rate: 40, lift, events });
      return new Response(JSON.stringify({ agents: {
        'planner:pmjdy': e(4, 3, 35, [{ at: Date.parse('2026-10-05T00:00:00Z'), label: 'tara_target_gap_v1', goal: 'g', status: 'worked' }, { at: Date.parse('2026-10-11T00:00:00Z'), label: 'tara_target_gap_v1', goal: 'g', status: 'pending' }]),
        focus: e(2, 0, -40), sender: e(0, 0, null), insights: e(5, 3, 1),
      } }), { status: 200 });
    }
    if (path === '/agent/feed/trace') return new Response(JSON.stringify({ journeys: [{ feed_id: 'f1', message: 'Keep the kiosk open till 8 pm', fed_by: 'sumit', csp_code: '1A1', csp_name: 'Abhay', state: 'sent', hops: [
      { step: 0, event: 'fed', level: 'operator', agent: null, detail: 'Fed by sumit', at: 1792660000000 },
      { step: 1, event: 'received', level: 'circle', agent: 'LHO agent: Chandigarh', detail: 'Received by the LHO agent: Chandigarh', at: 1792660000000 },
      { step: 2, event: 'passed_down', level: 'rbo', agent: 'RBO agent: Ambala', detail: 'Passed down to the RBO agent: Ambala', at: 1792660000000 },
      { step: 3, event: 'reached_focus_agent', level: 'csp', agent: 'Focus agent of Abhay', detail: 'Reached the CSP agent', at: 1792660000000 },
      { step: 4, event: 'sent', level: 'csp', agent: null, detail: 'Handed to the WhatsApp sender, exactly as written', at: 1792660100000 },
    ] }] }), { status: 200 });
    if (path === '/agent/feed/chat') return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('FeedAgentPage list', () => {
  it('shows the mapping as LHO > RBO > Branch > CSP, opens levels on click, and unverified RBOs are called that', async () => {
    stub();
    render(<FeedAgentPage />);
    await screen.findByText('Chandigarh');
    expect(screen.getByText('Patna')).toBeTruthy();
    expect(screen.queryByText('Abhay')).toBeNull(); // collapsed until opened
    await userEvent.click(screen.getByText('Chandigarh'));
    await userEvent.click(screen.getByText('Ambala'));
    await userEvent.click(screen.getByText('PANCHRUKHI'));
    expect(await screen.findByText('Abhay')).toBeTruthy();
    await userEvent.click(screen.getByText('Patna'));
    expect(screen.getByText('RBO not verified')).toBeTruthy();
  });

  it('search opens the tree, and the pencil on a level opens that level\'s agent for writing', async () => {
    const calls = stub();
    render(<FeedAgentPage />);
    await screen.findByText('Chandigarh');
    await userEvent.type(screen.getByLabelText('Search CSPs'), 'abhay');
    expect(await screen.findByText('Abhay')).toBeTruthy();
    expect(screen.queryByText('Bala')).toBeNull();
    await userEvent.click(screen.getAllByTitle('Write to this RBO agent')[0]);
    await waitFor(() => expect(calls.some((c) => c.includes('/agent/feed/chat') && decodeURIComponent(c).includes('agent=rbo:Ambala'))).toBe(true));
    expect(await screen.findByText(/Message RBO Agent · Ambala/)).toBeTruthy();
    expect(screen.getByText(/shared: a note here applies to all 2 CSPs under Ambala/)).toBeTruthy();
  });

  it('shows how many messages went to the CSP, and a click opens the raw text with its template version on top', async () => {
    stub();
    render(<FeedAgentPage />);
    await screen.findByText('Chandigarh');
    await userEvent.type(screen.getByLabelText('Search CSPs'), 'abhay');
    await userEvent.click(await screen.findByText('Abhay'));
    const head = await screen.findByText(/message sent to Abhay, 1 more planned or held/);
    await userEvent.click(head);
    const items = await screen.findAllByTestId('feed-sent-item');
    expect(items).toHaveLength(2);
    await userEvent.click(items[1]);
    const raw = await screen.findByTestId('feed-raw');
    expect(raw.textContent).toContain('tara_target_gap_v1');
    expect(raw.textContent).toContain('v1');
    expect(raw.querySelector('pre')?.textContent).toBe('Namaste Asha ji, PMJDY 2 baaki' + String.fromCharCode(10, 10) + 'Aaj hi karein');
  });

  it('puts effectiveness on every mapping node, a business-wide strip, and a card for the selected CSP', async () => {
    stub();
    render(<FeedAgentPage />);
    const strip = await screen.findByTestId('feed-strip');
    expect(strip.textContent).toContain('All agents so far: 41 messages sent. 40 are a week old or more');
    expect(strip.textContent).toContain("After 40% of them the CSP's number went up. In weeks with no message it went up 30% of the time (10 points better than weeks with no message)");
    await screen.findByText('Chandigarh');
    expect(await screen.findByTitle(/After 5 of 10 messages the CSP's number went up within a week. That is 20 points better/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Search CSPs'), 'abhay');
    await userEvent.click(await screen.findByText('Abhay'));
    const card = await screen.findByTestId('feed-eff');
    expect(card.textContent).toContain('How it is doing: Abhay');
    expect(card.textContent).toContain('50%');
    await userEvent.click(await screen.findByTestId('feed-up-lho'));
    await waitFor(() => expect(screen.getByTestId('feed-eff').textContent).toContain('LHO Chandigarh (all 2 CSPs under it)'));
  });

  it('every agent card carries its effectiveness in the corner, and clicking an agent shows its own detail', async () => {
    stub();
    render(<FeedAgentPage />);
    await screen.findByText('Chandigarh');
    await userEvent.type(screen.getByLabelText('Search CSPs'), 'abhay');
    await userEvent.click(await screen.findByText('Abhay'));
    const pm = await screen.findByTestId('feed-agent-planner:pmjdy');
    await waitFor(() => expect(pm.querySelector('.fa-corner')?.textContent).toBe('75%'));
    expect(pm.querySelector('.fa-corner')?.className).toContain('up');
    expect(screen.getByTestId('feed-agent-focus').querySelector('.fa-corner')?.className).toContain('down');
    expect(screen.getByTestId('feed-agent-sender').querySelector('.fa-corner')?.textContent).toBe('–');
    expect(screen.getByTestId('feed-agent-insights').querySelector('.fa-corner')?.className).toContain('flat');
    expect(screen.getByTestId('feed-up-lho').querySelector('.fa-corner')?.textContent).toBe('50%');
    await userEvent.click(pm);
    const detail = await screen.findByTestId('feed-eff-agent');
    expect(detail.textContent).toContain('How it is doing: PMJDY Agent');
    expect(detail.textContent).toContain('Judged on its own work.');
    expect(within(screen.getByTestId('feed-eff-events')).getByText('went up afterwards')).toBeTruthy();
    expect(within(screen.getByTestId('feed-eff-events')).getByText('too new to tell')).toBeTruthy();
    await userEvent.click(screen.getByTestId('feed-up-rbo'));
    await waitFor(() => expect(screen.queryByTestId('feed-eff-agent')).toBeNull());
    expect(screen.getByTestId('feed-eff').textContent).toContain('RBO Ambala');
  });
});

describe('FeedAgentPage trace', () => {
  it('shows every step a fed message took down the hierarchy to the chosen CSP', async () => {
    stub();
    render(<FeedAgentPage />);
    await screen.findByText('Chandigarh');
    await userEvent.click(screen.getByText('Chandigarh'));
    await userEvent.click(screen.getByText('Ambala'));
    await userEvent.click(screen.getByText('PANCHRUKHI'));
    await userEvent.click(await screen.findByText('Abhay'));
    const box = await screen.findByTestId('feed-trace');
    expect(await within(box).findByText(/Keep the kiosk open till 8 pm/)).toBeTruthy();
    const steps = within(box).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(steps).toHaveLength(5);
    expect(steps[1]).toContain('LHO agent: Chandigarh');
    expect(steps[2]).toContain('RBO agent: Ambala');
    expect(steps[4]).toContain('exactly as written');
    expect(box.querySelector('.fa-state--sent')?.textContent).toBe('Sent');
  });
});
