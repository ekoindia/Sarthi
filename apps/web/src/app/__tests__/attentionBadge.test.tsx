import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppRail } from '../../shell/AppRail';
import { useAttentionCount } from '../useAttentionCount';

let waiting: { proposals: number; findings: unknown[] };
const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', status: 'active' }] });
  if (url.includes('/today')) return ok({ waiting });
  return ok({ error: { message: 'unexpected' } }, 404);
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn((url: string) => respond(String(url)))));
afterEach(() => vi.unstubAllGlobals());

function Rail({ enabled }: { enabled: boolean }) {
  const attention = useAttentionCount(enabled, 60_000);
  return <MemoryRouter><AppRail nav={[{ to: '/today', label: 'Today', icon: 'dashboard', testid: 'nav-today', badge: attention }]} user={{ name: 'Test User' }} onSignOut={() => undefined} /></MemoryRouter>;
}

describe('attention badge on the Today icon', () => {
  it('shows how many things need a person: approvals waiting plus open problems', async () => {
    waiting = { proposals: 2, findings: [{}] };
    render(<Rail enabled />);
    expect((await screen.findByRole('status')).textContent).toBe('3');
    expect(screen.getByLabelText('3 need attention')).toBeTruthy();
  });

  it('shows nothing when nothing needs anyone', async () => {
    waiting = { proposals: 0, findings: [] };
    render(<Rail enabled />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not even ask when the person is not an operator or admin', async () => {
    waiting = { proposals: 5, findings: [] };
    render(<Rail enabled={false} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
