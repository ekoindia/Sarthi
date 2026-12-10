import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { WorkspacePage } from '../WorkspacePage';

const session = { id: 's1', business_id: 'b1', title: 'Chat', updated_at: 1, running: 0, pending: 0 };
let view: unknown;
let posted: Array<{ url: string; body: unknown }>;

function respond(url: string, init?: RequestInit) {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (method === 'POST') posted.push({ url, body });
  const ok = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
  if (url.includes('/workspace/businesses/b1/activity')) {
    const kind = new URL(url, 'http://x').searchParams.get('kind');
    if (kind === 'rm_calls') return ok({ kind, today: '2026-10-27', days: [{ day: '2026-10-27', calls: 1, outcomes_recorded: 0, rms: 1, items: [{ rm: 'Amuda', code: 'T1', csp: 'Sunita Devi', priority: 'urgent', rank: 1, why: ['Earnings fell'], say: ['Ask about the terminal'], outcome: 'open', note: null }] }] });
    if (kind === 'ai_calls') return ok({ kind, today: '2026-10-27', days: [{ id: 'l1', day: '2026-10-28', circle: 'Delhi', login_date: '2026-10-28', says: 'APY PMJJBY PMSBY', status: 'scheduled', by: 'op', campaign: 'Delhi 4-day', counts: { planned: 36 }, results_back: 0, calls: [{ csp: 'Sunita Devi', code: 'T1', branch: 'Dilshad', scheme: 'PMSBY', status: 'planned', detail: null, handed_at: null, result: null }] }] });
    const day = new URL(url, 'http://x').searchParams.get('day');
    return ok({ kind: 'plan', today: '2026-10-27', days: [{ day: '2026-10-27', messages: 2, states: [{ channel: 'whatsapp', status: 'included_in_export', n: 2 }], plans: { verified: 2 } }], messages: day ? [{ id: 'n1', csp: 'Sunita Devi', code: 'T1', channel: 'whatsapp', status: 'included_in_export', day, sent_at: null, logic: 'SARA', text: 'PMSBY 3 karwao', because: 'Behind', held: null, error: null, plan: 'behind on PMSBY', plan_version: 2 }] : undefined });
  }
  if (url.endsWith('/workspace/businesses')) return ok({ data: [{ id: 'b1', external_ref: 'SBI', name: 'SBI Kiosk', status: 'active', sessions: 1, running: 0, pending: 1 }] });
  if (url.includes('/workspace/sessions?')) return ok({ data: [session] });
  if (url.endsWith('/workspace/sessions/s1')) return ok(view);
  if (url.endsWith('/messages')) return ok({ run_id: 'r1' }, 202);
  if (url.includes('/proposals/p1/approve')) return ok({ status: 'applied' });
  if (url.endsWith('/members')) return ok({ message: 'Invited.' });
  if (url.endsWith('/members/remove')) return ok({ message: 'guest@gmail.com was removed.' });
  return ok({ error: { code: 'nf', message: `unexpected ${url}` } }, 404);
}

beforeEach(() => {
  posted = [];
  view = {
    session,
    access: 'full',
    messages: [
      { id: 'm1', role: 'user', text: 'how is it going?', created_at: 1000 },
      { id: 'm2', role: 'assistant', text: 'Quiet week.', created_at: 3000 },
    ],
    runs: [
      { id: 'r1', status: 'done', started_at: 1500, finished_at: 2900, error: null, steps: [
        { id: 'st1', seq: 1, kind: 'lookup', title: 'Opened the overview of SBI Kiosk', detail: '310 CSPs', status: 'done', started_at: 1600, ended_at: 1700 },
      ] },
    ],
    proposals: [{ id: 'p1', summary: 'Change SBI Kiosk: notes → Pilot', status: 'pending', result: null, created_at: 2500 }],
    artifacts: [],
    members: [
      { kind: 'login', email: 'mate@x.in', access: 'ask', role: 'business_admin' },
      { kind: 'guest', email: 'guest@gmail.com', access: 'view', last_opened_at: null },
    ],
  };
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => respond(String(url), init)));
});
afterEach(() => vi.unstubAllGlobals());

describe('WorkspacePage', () => {
  it('shows businesses, opens one, and shows the conversation with a collapsible step breakdown', async () => {
    render(<WorkspacePage />);
    const biz = await screen.findByTestId('ws-biz-SBI');
    expect(biz.textContent).toContain('1 to approve');
    fireEvent.click(biz);
    fireEvent.click(await screen.findByText('Chat'));
    expect(await screen.findByText('how is it going?')).toBeTruthy();
    expect(screen.getByText('Quiet week.')).toBeTruthy();
    // the log is on the page like Claude Code's: "Ran 1 command", each step with its first finding beneath it
    expect(screen.getByText(/Ran 1 command/)).toBeTruthy();
    expect(screen.getByText(/⎿ 310 CSPs/)).toBeTruthy();
    expect(screen.getAllByText('Opened the overview of SBI Kiosk').length).toBeGreaterThan(0);
    // each step opens on a click to show what it found
    fireEvent.click(screen.getByText('Opened the overview of SBI Kiosk', { selector: 'summary' }));
    expect(screen.getByText('310 CSPs')).toBeTruthy();
  });

  it('a side panel beside the chat shows the environment, context, tools used and outputs of the conversation', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByText('Chat'));
    const panel = await screen.findByTestId('ws-activity');
    expect(panel.textContent).toContain('SBI Kiosk');
    expect(panel.textContent).toContain('Environment');
    expect(panel.textContent).toContain('Context');
    expect(screen.getByTestId('ws-tools-used').textContent).toContain('Opened the overview of SBI Kiosk');
    expect(screen.getByTestId('ws-outputs').textContent).toContain('Change SBI Kiosk: notes');
    expect(screen.getByTestId('ws-outputs').textContent).toContain('waiting');
  });

  it('the business has a Plan and activity view: pick plan, RM calls or AI calling, click a day, click a row to see why', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByTestId('ws-open-plan'));
    const panel = await screen.findByTestId('ws-business-activity');
    // plan and messages: a day with its plans and message states; clicking it lists the messages, each opening to its reason
    fireEvent.click(await within(panel).findByText(/2026-10-27 \(today\)/));
    fireEvent.click(await within(panel).findByText(/Sunita Devi/));
    expect(await within(panel).findByText(/behind on PMSBY/)).toBeTruthy();
    // RM calls
    fireEvent.change(within(panel).getByTestId('ws-activity-kind'), { target: { value: 'rm_calls' } });
    expect(await within(panel).findByText(/1 call planned for 1 RM/)).toBeTruthy();
    fireEvent.click(within(panel).getByText(/Amuda/));
    expect(within(panel).getByText(/Earnings fell/)).toBeTruthy();
    // AI calling
    fireEvent.change(within(panel).getByTestId('ws-activity-kind'), { target: { value: 'ai_calls' } });
    expect(await within(panel).findByText(/36 planned/)).toBeTruthy();
    expect(within(panel).getByText(/APY PMJJBY PMSBY/)).toBeTruthy();
  });

  it('a pending change waits for an explicit Approve', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByText('Chat'));
    expect(await screen.findByText('Waiting for your OK')).toBeTruthy();
    expect(posted.some((p) => p.url.includes('/proposals/'))).toBe(false);
    fireEvent.click(screen.getByText('Approve'));
    await waitFor(() => expect(posted.some((p) => p.url.includes('/proposals/p1/approve'))).toBe(true));
  });

  it('sending a message posts it to the open conversation', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByText('Chat'));
    await screen.findByText('Quiet week.');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'which CSPs went quiet?' } });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(posted.find((p) => p.url.endsWith('/messages'))?.body).toEqual({ text: 'which CSPs went quiet?', attachments: [] }));
  });

  it('a file can be attached, shows as a chip you can remove, and goes with the message', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByText('Chat'));
    await screen.findByText('Quiet week.');
    const file = new File(['name,amount' + String.fromCharCode(10) + 'Asha,100'], 'notes.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('ws-file-input'), { target: { files: [file] } });
    expect(await screen.findByText('notes.csv')).toBeTruthy();
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(false); // a file alone is enough to send
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => {
      const body = posted.find((p) => p.url.endsWith('/messages'))?.body as { text: string; attachments: Array<{ name: string; mime: string; data: string }> };
      expect(body.attachments.map((a) => a.name)).toEqual(['notes.csv']);
      expect(atob(body.attachments[0].data)).toContain('Asha,100');
    });
  });

  it('a Word file is refused with a plain sentence and nothing is attached', async () => {
    render(<WorkspacePage />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    fireEvent.click(await screen.findByText('Chat'));
    await screen.findByText('Quiet week.');
    fireEvent.change(screen.getByTestId('ws-file-input'), { target: { files: [new File(['x'], 'report.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })] } });
    expect(await screen.findByText(/cannot be read here/)).toBeTruthy();
    expect(screen.queryByTestId('ws-picked')).toBeNull();
  });

  it('shows the Add a new business entry', async () => {
    render(<WorkspacePage />);
    expect(await screen.findByTestId('ws-new-business')).toBeTruthy();
    expect(screen.getByTestId('ws-empty')).toBeTruthy();
  });
});

async function openConversation() {
  render(<WorkspacePage />);
  fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
  fireEvent.click(await screen.findByText('Chat'));
  await screen.findByText('Quiet week.');
}

describe('WorkspacePage — who can do what', () => {
  it('the invite box lets you choose what the person can do, and sends that choice', async () => {
    await openConversation();
    const levels = Array.from((screen.getByLabelText('What they can do') as HTMLSelectElement).options).map((o) => o.value);
    expect(levels).toEqual(['view', 'ask', 'suggest', 'full']);
    fireEvent.change(screen.getByLabelText('Invite by email'), { target: { value: 'new@eko.co.in' } });
    fireEvent.change(screen.getByLabelText('What they can do'), { target: { value: 'suggest' } });
    fireEvent.click(screen.getByText('Invite'));
    await waitFor(() => expect(posted.find((p) => p.url.endsWith('/members'))?.body).toEqual({ email: 'new@eko.co.in', access: 'suggest' }));
  });

  it('shows who is in the conversation with their level, and can remove someone', async () => {
    await openConversation();
    const people = screen.getByTestId('ws-people');
    expect(people.textContent).toContain('mate@x.in');
    expect(people.textContent).toContain('Can ask');
    expect(people.textContent).toContain('guest@gmail.com');
    expect(people.textContent).toContain('View only · guest');
    fireEvent.click(screen.getByLabelText('Remove guest@gmail.com'));
    await waitFor(() => expect(posted.find((p) => p.url.endsWith('/members/remove'))?.body).toEqual({ email: 'guest@gmail.com' }));
  });

  it('someone with view-only access can read but is not offered a way to ask, invite or approve', async () => {
    (view as { access: string }).access = 'view';
    (view as { members: unknown[] }).members = [];
    await openConversation();
    expect(screen.getByTestId('ws-readonly').textContent).toContain('not given access to ask');
    expect(screen.queryByLabelText('Invite by email')).toBeNull();
    expect(screen.queryByText('Approve')).toBeNull();
    expect(screen.getByText(/Waiting for someone with full access/)).toBeTruthy();
    expect((screen.getByLabelText('Message').closest('form') as HTMLFormElement).hidden).toBe(true);
  });

  it('a guest has no way to add a business or start a conversation, and cannot invite or approve', async () => {
    (view as { access: string }).access = 'suggest';
    (view as { members: unknown[] }).members = [];
    render(<WorkspacePage guest />);
    fireEvent.click(await screen.findByTestId('ws-biz-SBI'));
    expect(screen.queryByTestId('ws-new-business')).toBeNull();
    expect(screen.queryByTestId('ws-new-conversation')).toBeNull();
    fireEvent.click(await screen.findByText('Chat'));
    await screen.findByText('Quiet week.');
    expect(screen.queryByLabelText('Invite by email')).toBeNull();
    expect(screen.queryByText('Approve')).toBeNull();
    // but can ask
    expect((screen.getByLabelText('Message').closest('form') as HTMLFormElement).hidden).toBe(false);
  });

  it('the emailed link (…/workspace?s=<id>) opens straight into that conversation', async () => {
    window.history.pushState({}, '', '/workspace?s=s1');
    try {
      render(<WorkspacePage guest />);
      expect(await screen.findByText('Quiet week.')).toBeTruthy();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });
});
