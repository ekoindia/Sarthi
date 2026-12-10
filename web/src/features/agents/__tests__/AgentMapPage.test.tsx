import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AgentMapPage, tablesOf, countText } from '../AgentMapPage';

const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/agents-overview/tables')) return ok({ as_of: Date.now(), tables: { goal: { total: 1200, today: 30, last_at: Date.now() }, nudge: { total: 5000, today: 0, last_at: null }, org_node: { total: 636, today: 635, last_at: Date.now(), mode: 'refreshed' } } });
  if (url.includes('/agents-overview/prunable')) return ok({ plans: 65182, snapshots: 43830, rules: { plan_days: 30, snapshot_days: 14 } });
  if (url.includes('/agents-overview/recent')) return ok({ items: [{ at: Date.now(), who: 'Abhay', title: 'Sent on whatsapp: PMJJBY', why: 'Behind pace.' }], note: null });
  if (url.includes('/agents-overview')) return ok({ agents: [{ key: 'planner', health: 'attention', problem: '2 did not go out today', headline: '40 sent today', today: { done: 40, failed: 2 }, last_run_at: Date.now() - 60000 }] });
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

describe('AgentMapPage', () => {
  it('puts the live row count of each table on its box and marks the ones that grew today', async () => {
    const { container } = render(<AgentMapPage />);
    await waitFor(() => expect(container.querySelector('text[data-ct="goal"]')?.textContent).toBe('1,200 rows · +30 today'));
    expect(container.querySelector('text[data-ct="nudge"]')?.textContent).toBe('5,000 rows');
    expect(container.querySelector('g[data-t="goal"]')?.classList.contains('grew')).toBe(true);
    expect(container.querySelector('g[data-t="nudge"]')?.classList.contains('grew')).toBe(false);
    expect(container.querySelector('text[data-ct="org_node"]')?.textContent).toBe('636 rows · refreshed today');
    expect(container.querySelector('g[data-t="org_node"]')?.classList.contains('grew')).toBe(false);
  });

  it('clicking an agent lights its tables, shows its live state and what it did lately and why', async () => {
    const { container } = render(<AgentMapPage />);
    await screen.findByText('40 sent today');
    expect(screen.getByText('Needs attention')).toBeTruthy();
    fireEvent.click(screen.getByTestId('map-agent-0'));
    const lit = [...container.querySelectorAll('g.lit')].map((g) => g.getAttribute('data-t'));
    expect(lit).toEqual(expect.arrayContaining(['goal', 'agent_plan', 'nudge']));
    expect(container.querySelectorAll('g.dim').length).toBeGreaterThan(5);
    expect(screen.getByText('2 did not go out today')).toBeTruthy();
    expect(await screen.findByText(/Sent on whatsapp: PMJJBY/)).toBeTruthy();
    expect(screen.getByText(/Why: Behind pace/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('map-agent-0'));
    expect(container.querySelectorAll('g.dim').length).toBe(0);
  });

  it('says how much history is piling up, and that nothing is deleted automatically', async () => {
    render(<AgentMapPage />);
    const note = await screen.findByTestId('agent-prunable');
    expect(note.textContent).toContain('65,182');
    expect(note.textContent).toContain('43,830');
    expect(note.textContent).toContain('Nothing is deleted automatically');
  });

  it('helpers', () => {
    expect(tablesOf('goal, product_activity → agent_plan → nudge')).toEqual(expect.arrayContaining(['goal', 'product_activity', 'agent_plan', 'nudge']));
    expect(countText(undefined)).toBe('');
  });
});
