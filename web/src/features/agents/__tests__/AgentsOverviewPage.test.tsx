import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AgentsOverviewPage, lastRunText, countText } from '../AgentsOverviewPage';

let data: unknown;
const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/agents-overview/tables')) return ok({ as_of: Date.now(), tables: { goal: { total: 1200, today: 30, last_at: Date.now() }, nudge: { total: 5000, today: 0, last_at: null }, org_node: { total: 636, today: 635, last_at: Date.now(), mode: 'refreshed' } } });
  if (url.includes('/agents-overview/prunable')) return ok({ plans: 65182, snapshots: 43830, rules: { plan_days: 30, snapshot_days: 14 } });
  if (url.includes('/agents-overview/recent')) return ok({ items: [{ at: Date.now(), who: 'Abhay', title: 'Told them to focus on PMJJBY', why: 'PMJJBY is the scheme with the most room for them this week.' }], note: null });
  if (url.includes('/agents-overview')) return ok(data);
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

const agent = (over: Record<string, unknown>) => ({ key: 'k', tables: ['goal', 'agent_plan', 'nudge'], name: 'Agent', purpose: 'Does a thing.', group: 'Messaging', link: '/messages', health: 'ok', problem: null, headline: '5 sent today', today: { done: 5, failed: 0 }, last_run_at: Date.now() - 5 * 60000, ...over });

describe('AgentsOverviewPage', () => {
  it('shows every agent grouped with a plain health banner; only agents that need attention start open', async () => {
    data = {
      business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19',
      summary: { total: 3, need_attention: 1, headline: '1 of 3 agents need attention.' },
      agents: [
        agent({ key: 'sara', name: 'SARA — scheme focus', link: '/sara-digest' }),
        agent({ key: 'voice', name: 'Voice AI — Login Day calls', group: 'Calling', link: '/login-day', health: 'attention', problem: '2 did not go out today', headline: '3 calls handed over today' }),
        agent({ key: 'watchdog', name: 'Ops watchdog', group: 'Health', health: 'quiet', link: '/watchdog', headline: 'Has not run yet', last_run_at: null }),
      ],
    };
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    expect(await screen.findByText('1 of 3 agents need attention.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Messaging' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Calling' })).toBeTruthy();
    expect(screen.getByTestId('agent-voice').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('2 did not go out today')).toBeTruthy();
    expect(screen.getByTestId('agent-open-voice').getAttribute('href')).toBe('/login-day');
    expect(screen.getByTestId('agent-sara').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('agent-open-sara')).toBeNull();
  });

  it('clicking an agent opens it: its purpose, numbers, and the latest actions with the reason', async () => {
    data = { business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19', summary: { total: 1, need_attention: 0, headline: 'All 1 agents are running normally.' }, agents: [agent({ key: 'sara', name: 'SARA — scheme focus', link: '/sara-digest', purpose: 'Tells each CSP which scheme to push.' })] };
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    await screen.findByText('All 1 agents are running normally.');
    expect(screen.queryByText('Tells each CSP which scheme to push.')).toBeNull();
    fireEvent.click(screen.getByTestId('agent-sara'));
    expect(screen.getByText('Tells each CSP which scheme to push.')).toBeTruthy();
    expect(await screen.findByText(/Told them to focus on PMJJBY/)).toBeTruthy();
    expect(screen.getByText(/Why: PMJJBY is the scheme with the most room/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('agent-sara'));
    expect(screen.queryByText('Tells each CSP which scheme to push.')).toBeNull();
  });

  it('the filter chips narrow the list, and a group folds when its title is clicked', async () => {
    data = {
      business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19', summary: { total: 2, need_attention: 1, headline: '1 of 2 agents need attention.' },
      agents: [agent({ key: 'sara', name: 'SARA' }), agent({ key: 'voice', name: 'Voice AI', group: 'Calling', health: 'attention', problem: 'x' })],
    };
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    await screen.findByText('1 of 2 agents need attention.');
    fireEvent.click(screen.getByRole('button', { name: /^Needs attention/ }));
    expect(screen.queryByTestId('agent-sara')).toBeNull();
    expect(screen.getByTestId('agent-voice')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^All/ }));
    fireEvent.click(screen.getByRole('button', { name: /Messaging/ }));
    expect(screen.queryByTestId('agent-sara')).toBeNull();
  });

  it('says how many agents there are and how the day flows, and a step opens to say what it does', async () => {
    data = {
      business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19', summary: { total: 1, need_attention: 0, headline: 'All 1 agents are running normally.' }, agents: [agent({ key: 'sara' })],
      fleet: { job_agents: 11, hierarchy_agents: 636, csp_agents: 558, total: 1205, levels: [{ level: 'circle', name: 'Circle (LHO)', agents: 16, active: 16 }, { level: 'rm', name: 'RM', agents: 100, active: 90 }] },
      flow: [
        { key: 'data', label: 'Data in', value: 'Copied from SBI', detail: 'The SBI database is copied in every day.', at: Date.now() - 3600e3, health: 'ok' },
        { key: 'send', label: 'Send', value: '40 sent, 2 failed', detail: 'WhatsApp and email go out through the senders.', at: null, health: 'attention' },
      ],
    };
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    const fleet = await screen.findByTestId('agent-fleet');
    expect(fleet.textContent).toContain('1,205');
    expect(fleet.textContent).toContain('636');
    expect(fleet.textContent).toContain('Circle (LHO)');
    expect(screen.getByTestId('flow-send').className).toContain('attention');
    expect(screen.queryByText('WhatsApp and email go out through the senders.')).toBeNull();
    fireEvent.click(screen.getByTestId('flow-send'));
    expect(screen.getByText('WhatsApp and email go out through the senders.')).toBeTruthy();
  });

  it('puts the live row count on each table box, says refreshed for daily-synced tables, and clicking an agent lights its tables', async () => {
    data = { business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19', summary: { total: 1, need_attention: 0, headline: 'All 1 agents are running normally.' }, agents: [agent({ key: 'planner', name: 'Daily planner', tables: ['goal', 'agent_plan', 'nudge'] })] };
    const { container } = render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    await waitFor(() => expect(container.querySelector('text[data-ct="goal"]')?.textContent).toBe('1,200 rows · +30 today'));
    expect(container.querySelector('text[data-ct="org_node"]')?.textContent).toBe('636 rows · refreshed today');
    expect(container.querySelector('g[data-t="org_node"]')?.classList.contains('grew')).toBe(false);
    expect(container.querySelector('g[data-t="goal"]')?.classList.contains('grew')).toBe(true);
    expect(container.querySelectorAll('g.dim').length).toBe(0);
    fireEvent.click(screen.getByTestId('agent-planner'));
    const lit = [...container.querySelectorAll('g.lit')].map((g) => g.getAttribute('data-t'));
    expect(lit).toEqual(expect.arrayContaining(['goal', 'agent_plan', 'nudge']));
    expect(container.querySelectorAll('g.dim').length).toBeGreaterThan(5);
    expect(screen.getByTestId('agent-tables-planner')).toBeTruthy();
    expect(countText(undefined)).toBe('');
  });

  it('says how much history is piling up and that the tidy-up clears it weekly', async () => {
    data = { business: { id: 'b1', name: 'SBI Kiosk' }, today: '2026-10-19', summary: { total: 1, need_attention: 0, headline: 'All 1 agents are running normally.' }, agents: [agent({ key: 'sara' })] };
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    const note = await screen.findByTestId('agent-prunable');
    expect(note.textContent).toContain('65,182');
    expect(note.textContent).toContain('43,830');
    expect(note.textContent).toContain('every Sunday');
  });

  it('a failure to load is shown as a readable message', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (String(url).includes('/agents-overview') ? ok({ error: { message: 'Name a businessId.' } }, 400) : respond(String(url)))));
    render(<MemoryRouter><AgentsOverviewPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('says when an agent last ran in words', () => {
    const now = 1_000_000_000_000;
    expect(lastRunText(now - 30000, now)).toBe('Just now');
    expect(lastRunText(now - 5 * 60000, now)).toBe('5 min ago');
    expect(lastRunText(now - 3 * 3600e3, now)).toBe('3 hr ago');
    expect(lastRunText(now - 49 * 3600e3, now)).toBe('2 days ago');
    expect(lastRunText(null, now)).toBe('No run recorded');
  });
});
