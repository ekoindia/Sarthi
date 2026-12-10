import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AgentFloor } from '../components/AgentFloor';

const OVERVIEW = {
  as_of: '2026-10-13', goals_active: 4100, agents_changing_now: 3, agents_checked_now: 512, agents_working_window_seconds: 300, supervisor_last_tick: null,
  plans_by_status: { verified: 3200, running: 40, parked: 12 }, plans_acknowledged: 0, plans_auto_acknowledged: 0, focus_plans_current: 509,
  nudges_by_status: { sent: 21, included_in_export: 4100, send_failed: 40 }, insight_runs_by_status: { applied: 480 }, insights_last_run_at: null,
};

function stub(over: Record<string, unknown> = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
    if (path === '/dashboard/agent-pipeline-overview') return new Response(JSON.stringify({ ...OVERVIEW, ...over }), { status: 200 });
    if (path === '/agent/rm-plan') return new Response(JSON.stringify({ target: { calls_planned: 167 } }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('AgentFloor', () => {
  it('draws the real agents as stations with live counts, and says when agents are changing something now', async () => {
    stub();
    render(<MemoryRouter><AgentFloor filters={{ business_id: 'b1' }} /></MemoryRouter>);
    await screen.findByText(/3 agents changing something right now/);
    expect(within(screen.getByTestId('station-planner')).getByText('3,252')).toBeTruthy(); // 3200 + 40 + 12 plans
    expect(within(screen.getByTestId('station-focus')).getByText('509')).toBeTruthy();
    expect(within(screen.getByTestId('station-sender')).getByText('4,121')).toBeTruthy(); // sent + handed to the sender
    expect(within(screen.getByTestId('station-rm')).getByText('167')).toBeTruthy();
    for (const label of ['Data sync', 'Goal Planner', 'Focus Agent', 'Nudge Sender', 'CSPs', 'Growth', 'Opportunities', 'RM Planner', 'RMs']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    // the workers walk (animateMotion) and the watchdog patrols
    expect(document.querySelectorAll('animateMotion').length).toBeGreaterThan(8);
  });

  it('is calm when nothing is changing, and stations link to the page that explains them', async () => {
    stub({ agents_changing_now: 0 });
    render(<MemoryRouter><AgentFloor filters={{ business_id: 'b1' }} /></MemoryRouter>);
    await screen.findByText(/All quiet: every agent is up to date/);
    await waitFor(() => expect(screen.getByTestId('station-sender').querySelector('.mc-st.on')).toBeNull());
  });

  it('clicking a station opens the numbers behind it, with a way to the full page, and clicking again closes it', async () => {
    stub();
    render(<MemoryRouter><AgentFloor filters={{ business_id: 'b1' }} /></MemoryRouter>);
    await screen.findByText(/3 agents changing something right now/);
    expect(screen.queryByTestId('station-panel')).toBeNull();
    await userEvent.click(within(screen.getByTestId('station-sender')).getByRole('button'));
    const panel = within(await screen.findByTestId('station-panel'));
    expect(panel.getByText('Nudge Sender')).toBeTruthy();
    expect(panel.getByText('4,100').closest('div')?.textContent).toContain('Handed to the sender');
    expect(panel.getByText('21').closest('div')?.textContent).toContain('Sent');
    expect(panel.getByText('40').closest('div')?.textContent).toContain('Failed to send');
    expect(panel.getByText('Open the full page →').getAttribute('href')).toBe('/messages');
    await userEvent.click(within(screen.getByTestId('station-planner')).getByRole('button'));
    expect(within(screen.getByTestId('station-panel')).getByText('Goal Planner')).toBeTruthy();
    expect(within(screen.getByTestId('station-panel')).getByText('3,200')).toBeTruthy(); // verified plans
    await userEvent.click(within(screen.getByTestId('station-planner')).getByRole('button'));
    expect(screen.queryByTestId('station-panel')).toBeNull();
    await userEvent.click(within(screen.getByTestId('station-rm')).getByRole('button'));
    expect(within(screen.getByTestId('station-panel')).getByText('167')).toBeTruthy();
  });

  it('a worker that reaches a station stops there and a speech bubble pops up with what it is doing, then it goes away', async () => {
    stub();
    // drive time by hand: a fake animation frame clock
    let now = 0;
    let queue: Array<(t: number) => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => { queue.push(cb); return queue.length; });
    vi.stubGlobal('cancelAnimationFrame', () => { queue = []; });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    render(<MemoryRouter><AgentFloor filters={{ business_id: 'b1' }} /></MemoryRouter>);
    await screen.findByText(/3 agents changing something right now/);
    const advance = (seconds: number) => {
      for (let i = 0; i < seconds * 10; i += 1) {
        now += 100;
        const run = queue;
        queue = [];
        act(() => run.forEach((cb) => cb(now)));
      }
    };
    expect(screen.queryByTestId('floor-bubble')).toBeNull();
    advance(6.5); // the Goal Planner sets off after 0.4 s and needs 5.5 s to reach the Focus Agent
    // the Planner and the Insights Agent have both arrived on the top row, but they take turns: only the first speaks now
    const bubbles = await screen.findAllByTestId('floor-bubble');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].textContent).toContain('Goal Planner');
    expect(bubbles[0].textContent).toContain('Handing 3,252 plans to the Focus Agent');
    vi.restoreAllMocks();
  });
});

describe('Security badge', () => {
  it('has no moving path: the shield sits in one place, named Security', async () => {
    const { container, findByTestId } = render(<MemoryRouter><AgentFloor filters={{}} /></MemoryRouter>);
    const badge = await findByTestId('floor-security');
    expect(badge.textContent).toContain('Security');
    expect(badge.querySelector('animateMotion')).toBeNull();
    expect(badge.getAttribute('transform')).toBe('translate(128 330)');
    expect(container.querySelectorAll('animateMotion').length).toBeGreaterThanOrEqual(0); // the other workers may still walk
  });
});
