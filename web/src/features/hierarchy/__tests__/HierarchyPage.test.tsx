import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: 'b1', picker: null }) }));
import { HierarchyPage } from '../HierarchyPage';

const node = (id: string, level: string, name: string, parent: string | null, n: number, over: Record<string, unknown> = {}) => ({
  id, level, key: name, name, parent_id: parent, status: 'active', csp_count: n, active_count: n, agent: `${level} agent: ${name}`, contacts: [], ...over,
});
const TREE = {
  totals: { parts: 6, agents: 6, csps: 167, levels: { co: 1, circle: 1, rbo: 2, branch: 1, ao: 1, rm: 1, dc: 1 } },
  nodes: [
    node('co', 'co', 'SBI CO', null, 554),
    node('c1', 'circle', 'Chandigarh', 'co', 167),
    node('r1', 'rbo', 'Ambala', 'c1', 100),
    node('r2', 'rbo', 'RBO 3 (name not verified)', 'c1', 67, { status: 'unknown' }),
    node('b1', 'branch', 'PANCHRUKHI (3241)', 'r1', 40),
    node('ao1', 'ao', 'AO LUDHIANA', 'c1', 30),
    node('rm1', 'rm', 'Amuda', null, 167, { contacts: [{ role: 'rm', name: 'Amuda', email: 'amuda@eko.in', mobile: '9000000001' }] }),
    node('dc1', 'dc', 'Anil Sharma', 'rm1', 85),
  ],
  issues: [{ kind: 'rbo_unknown', count: 244, words: 'RBO name not known (the branch master does not have this CSP)' }, { kind: 'dc_unassigned', count: 107, words: 'No DC named yet' }],
};
const DETAIL = {
  ...node('c1', 'circle', 'Chandigarh', 'co', 167), above: [{ id: 'co', level: 'co', name: 'SBI CO' }],
  below: [{ id: 'r1', level: 'rbo', name: 'Ambala', csp_count: 100 }, { id: 'r2', level: 'rbo', name: 'RBO 3 (name not verified)', csp_count: 67 }],
  contacts: [{ role: 'circle_head', name: null, email: 'lho@sbi.in', mobile: null }],
  csps: [{ code: '1A1', name: 'Abhay', active: true }, { code: '1A2', name: 'Bala', active: false }],
};

function stub() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    calls.push(u);
    const path = u.replace(/^.*\/api\/v1/, '').split('?')[0];
    if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
    if (path === '/org/node') return new Response(JSON.stringify(DETAIL), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('HierarchyPage', () => {
  it('shows how many parts, agents and CSPs there are, the tree, and what still needs fixing', async () => {
    stub();
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    expect(await within(tree).findByText('Chandigarh')).toBeTruthy();
    expect(screen.getByText('Parts of the hierarchy')).toBeTruthy();
    const issues = screen.getByTestId('hierarchy-issues');
    expect(issues.textContent).toContain('244');
    expect(issues.textContent).toContain('RBO name not known');
  });

  it('opens a circle to its RBOs and branches, marks an unverified RBO, and shows the agent, contacts and CSPs of a part on click', async () => {
    const calls = stub();
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    await userEvent.click(await within(tree).findByLabelText('Open Chandigarh'));
    expect(await within(tree).findByText('Ambala')).toBeTruthy();
    expect(within(tree).getByText('name not verified')).toBeTruthy();
    await userEvent.click(within(tree).getByText('Chandigarh'));
    const detail = await screen.findByTestId('hierarchy-detail');
    expect(await within(detail).findByText('circle agent: Chandigarh')).toBeTruthy();
    expect(detail.textContent).toContain('lho@sbi.in');
    expect(detail.textContent).toContain('Abhay');
    expect(detail.textContent).toContain('inactive');
    expect(calls.some((c) => c.includes('/org/node') && c.includes('id=c1'))).toBe(true);
  });

  it('a circle in a campaign shows it: how its CSPs are doing against the campaign, and each CSP shows its own days with the message and the AI call', async () => {
    const day = (date: string, ready: boolean, met: number | null) => ({ date, state: ready ? 'past' : 'upcoming', data_ready: ready, csps: 36, met_all: met, per_scheme: { apy: { target: 36, done: 20, credited: 18 }, pmjjby: { target: 72, done: 40, credited: 38 }, pmsby: { target: 108, done: 60, credited: 55 } }, messaged: 34, called: 30 });
    const campaign = {
      campaign: { id: 'k1', name: 'Delhi 4-day scheme campaign', circle: 'Delhi', status: 'active', dates: ['2026-10-28', '2026-10-29'], channels: ['whatsapp', 'ai_call'], targets: { apy: 1, pmjjby: 2, pmsby: 3 }, created_at: 1 },
      as_of: '2026-10-28', csps: 36, scope_csps: 36, headline: 'Through 2026-10-28: 9 of 36 CSPs met every target on the latest counted day (2026-10-28). APY 50% of target.', day_no: 1, total_days: 2,
      days: [day('2026-10-28', true, 9), day('2026-10-29', false, null)],
      totals: { apy: { label: 'APY', per_day: 1, target: 36, credited: 18, done: 20, pct: 50 }, pmjjby: { label: 'PMJJBY', per_day: 2, target: 72, credited: 38, done: 40, pct: 52.8 }, pmsby: { label: 'PMSBY', per_day: 3, target: 108, credited: 55, done: 60, pct: 50.9 } },
      reach: { whatsapp_opted_in: 35, with_phone: 36, messaged_any: 34, called_any: 30, call_results: 0 }, behind_count: 27, on_track: 9, behind: [], notes: [],
    };
    const view = {
      csp: { code: '1A1', name: 'Abhay', status: 'active', rm: null }, summary: 'Abhay.', focus: null, growth: [], opportunities: [], fed: [], goals: [], instructions: [], chain: [], context: [], sheet_calls: [], rm: [], messages: [], outputs: [], product_agents: [], logic_agents: [], logic_records: [], agents_above: [],
      campaign: [{ campaign: { id: 'k1', name: 'Delhi 4-day scheme campaign', circle: 'Delhi', status: 'active', targets: { apy: 1, pmjjby: 2, pmsby: 3 } }, as_of: '2026-10-28', gap: 3, days_met: 0, reasons: ['Transacting (25) but sold no APY: needed 1.'],
        days: [{ date: '2026-10-28', state: 'past', targets: { apy: 1, pmjjby: 2, pmsby: 3 }, done: { apy: 0, pmjjby: 2, pmsby: 3 }, met: false, message: { sent: 1, line: 'Campaign Din 1/2: aaj aapko APY 1, PMJJBY 2, PMSBY 3 karna hai.' }, call: { status: 'queued', result: false } }] }],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      if (path === '/org/node') return new Response(JSON.stringify({ ...DETAIL, campaigns: [campaign] }), { status: 200 });
      if (path === '/org/csp') return new Response(JSON.stringify(view), { status: 200 });
      return new Response('{}', { status: 200 });
    }));
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    await userEvent.click(within(tree).getByText('Chandigarh'));
    const node = await screen.findByTestId('node-campaign');
    expect(node.textContent).toContain('Campaign: Delhi 4-day scheme campaign');
    expect(node.textContent).toContain('9 of 36 CSPs met every target');
    expect(node.textContent).toContain('APY 1 a day each');
    await userEvent.click(await screen.findByLabelText('Open the agent of Abhay'));
    const mine = await screen.findByTestId('csp-campaign');
    expect(mine.textContent).toContain('0 of 1 days on target');
    expect(within(mine).getByTestId('csp-campaign-day-2026-10-28').textContent).toContain('APY 0, PMJJBY 2, PMSBY 3');
    expect(mine.textContent).toContain('1 sent');
    expect(mine.textContent).toContain('Campaign Din 1/2: aaj aapko APY 1');
    expect(mine.textContent).toContain('queued');
    expect(mine.textContent).toContain('Transacting (25) but sold no APY');
  });

  it('the field team side is RM then DC', async () => {
    stub();
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    await userEvent.click(within(tree).getByRole('tab', { name: 'Eko field team' }));
    await userEvent.click(await within(tree).findByLabelText('Open Amuda'));
    expect(await within(tree).findByText('Anil Sharma')).toBeTruthy();
  });
});

describe('HierarchyPage — one CSP agent', () => {
  it('click a CSP under a part and see its plan and why, what went out under which logic, and what it knows', async () => {
    const calls: string[] = [];
    const view = {
      csp: { code: '1A1', name: 'Abhay', status: 'active', rm: 'Amuda' },
      summary: 'Focus on PMJJBY because it is the product that unlocks the next DFS slab. Amuda is to call (urgent: Earnings fell).',
      focus: { product: 'PMJJBY', why: 'it is the product that unlocks the next DFS slab', rationale: 'One PMJJBY away from Slab-3', status: 'running', planned_for: '2026-10-23', considered: [{ product: 'PMSBY', pace_status: 'behind' }] },
      goals: [{ id: 'g1', title: 'PMJJBY', target_value: 14, progress_value: 13, progress_pct: 93, pace_status: 'on_track', unit: 'enrolments' }],
      messages: [{ id: 'n1', at: 1792660000000, channel: 'whatsapp', text: 'You are 1 short of PMJJBY', status: 'sent', logic: 'sara', logic_words: 'SARA', because: 'PMJJBY 13 of 14', held: null, basis: { plan: 'Period 2026-10: 93% (13/14), pace on_track', signals: ['Progress trend +1'], ask: 'Complete 1 more PMJJBY today', numbers: { progress: 13, target: 14, product: 'PMJJBY', days_left: 8, deadline: '2026-10-31' }, priority: 'normal', channel_chosen: 'whatsapp', send_between: '09:00 to 19:30', scheduled_for: '2026-10-23', approved_by: 'system:auto-ack-agent', generic_fallback: false, made_by: 'system:agent-sweep' } }],
      outputs: [{ id: 'o1', at: 1792660000000, logic: 'eyes', logic_words: 'E.Y.E.S', audience: 'dc', channel: 'email', recipient: 'dc@x.in', status: 'sent', because: '5 days with no transaction (step 5): the District Coordinator is told', facts: { because: 'x', days_inactive: 5, told: 'dc' } }],
      rm: [{ date: '2026-10-23', rm: 'Amuda', priority: 'urgent', why: ['Earnings fell'], what_to_say: [], outcome: 'open' }],
      logic_records: [{ logic: 'eyes', logic_words: 'E.Y.E.S', at: 1792660000000, what: '5 days with no transaction (step 5): messaged' }],
      agents_above: [{ level: 'circle', name: 'Chandigarh', agent: 'a' }, { level: 'rbo', name: 'Ambala', agent: 'b' }],
      context: [{ id: 'c1', source: 'feed', kind: 'feed_message', from: 'Chandigarh (circle)', at: 1, payload: { text: 'rain this week' } }],
      plans_made: { today: '2026-10-27', plans: [{ product: 'PMJJBY', version: 3, status: 'verified', planned_for: '2026-10-27', made_at: 1792660000000, why: 'One PMJJBY away from Slab-3', channel: 'whatsapp', messages_in_window: 1, withheld: null, facts: ['13 of 14 done'], generic: false, approved: true, is_focus: true }], lined_up: [{ channel: 'whatsapp', status: 'planned', day: '2026-10-27', between: '10:00 to 12:00', text: 'Sirf 1 PMJJBY baaki hai', logic: 'SARA', because: 'PMJJBY 13 of 14', held: null }], rm_calls: [{ day: '2026-10-27', rm: 'Amuda', priority: 'urgent', why: ['Earnings fell'], say: ['Ask about the terminal'], status: 'open' }] },
      sheet_calls: [], growth: [], opportunities: [], fed: [],
      chain: [{ instruction_id: 'i1', text: 'Rain week', agent: 'LHO: Chandigarh', depth: 0, reaches: 167, note: 'Given here.' }, { instruction_id: 'i1', text: 'Rain week', agent: 'RBO: Ambala', depth: 1, reaches: 100, note: 'Received from the agent above.' }],
      month_plan: { month: '2026-10', usual_inr: 100000, share_inr: 3571429, target_txns: 119048, mtd_txns: 500, mtd_source: 'dashboard', days_left: 5, per_day_txns: 23710, pct_done: 0, words: "Usual earnings about ₹1,00,000 a month. Its share of this month's ₹1,00,00,000 target is ₹35,71,429. The dashboard database shows 500 done so far this month." },
      product_agents: [{ goal_id: 'g1', product: 'PMJJBY', insight: 'PMJJBY: on track, 1 short of target.', plan: 'close the last one', is_focus: true, received: [{ kind: 'focus', text: 'Push PMJJBY this week', from: 'LHO: Chandigarh', note: 'Passed down by the LHO agent (Chandigarh) through the CSP agent.' }] }],
      logic_agents: [
        { logic: 'eyes', name: 'E.Y.E.S', does: 'Notices a CSP who has stopped transacting.', route: 'Straight to the CSP. Not told by the agents above.', never_held: false, messages: 2, sent: 1, not_sent: 1, held_now: null, last: { at: 1792660000000, status: 'sent', channel: 'whatsapp', because: '5 days with no transaction' } },
        { logic: 'eric', name: 'Eric', does: 'Watches the rural commission window.', route: 'Straight to the CSP. Not told by the agents above.', never_held: true, messages: 0, sent: 0, not_sent: 0, held_now: null, last: null },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url); calls.push(u);
      const path = u.replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      if (path === '/org/node') return new Response(JSON.stringify(DETAIL), { status: 200 });
      if (path === '/org/csp') return new Response(JSON.stringify(view), { status: 200 });
      return new Response('{}', { status: 200 });
    }));
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    await userEvent.click(within(tree).getByText('Chandigarh'));
    await userEvent.click(await screen.findByLabelText('Open the agent of Abhay'));
    const card = await screen.findByTestId('csp-agent');
    expect(within(card).getByTestId('csp-summary').textContent).toContain('Focus on PMJJBY');
    expect(card.textContent).toContain('it is the product that unlocks the next DFS slab');
    expect(card.textContent).toContain('SARA');
    const made = within(card).getByTestId('csp-plans-made');
    expect(made.textContent).toContain('plan v3, verified');
    expect(made.textContent).toContain('Sirf 1 PMJJBY baaki hai');
    expect(made.textContent).toContain('Amuda to call');
    expect(card.textContent).toContain('PMJJBY 13 of 14');
    expect(card.textContent).toContain('E.Y.E.S');
    expect(card.textContent).toContain('rain this week');
    expect(card.textContent).toContain('On what basis it was made and sent');
    expect(card.textContent).toContain('Period 2026-10: 93% (13/14), pace on_track');
    expect(card.textContent).toContain('Progress trend +1');
    expect(card.textContent).toContain('09:00 to 19:30');
    expect(card.textContent).toContain('system:auto-ack-agent');
    expect(within(card).getByTestId('csp-outputs').textContent).toContain('the District Coordinator is told');
    expect(within(card).getByTestId('csp-outputs').textContent).toContain('days inactive: 5');
    expect(calls.some((c) => c.includes('/org/csp') && c.includes('code=1A1'))).toBe(true);
    expect(screen.getByTestId('csp-chain').textContent).toContain('LHO: Chandigarh');
    expect(screen.getByTestId('csp-chain').textContent).toContain('RBO: Ambala');
    const mp = screen.getByTestId('csp-month-plan').textContent ?? '';
    expect(mp).toContain('Share ₹35,71,429');
    expect(mp).toContain('Target 1,19,048 transactions');
    expect(mp).toContain('Needs 23,710 a day for 5 days');
    expect(mp).toContain('The dashboard database shows 500 done so far this month');
    expect(screen.getByTestId('csp-product-agents').textContent).toContain('PMJJBY (focus)');
    expect(screen.getByTestId('csp-product-agents').textContent).toContain('LHO: Chandigarh told it:');
    expect(screen.getByTestId('csp-product-agents').textContent).toContain('Push PMJJBY this week');
    const logic = screen.getByTestId('csp-logic-agents').textContent ?? '';
    expect(logic).toContain('not in the chain');
    expect(logic).toContain('1 sent, 1 not sent');
    expect(logic).toContain('Nothing sent to this CSP yet.');
    expect(logic).toContain('Never held by an instruction.');
    await userEvent.click(within(card).getByLabelText('Close'));
    expect(screen.queryByTestId('csp-agent')).toBeNull();
  });
});

describe('HierarchyPage — telling an agent', () => {
  it('gives an instruction to the picked part and lists it with a withdraw button', async () => {
    const posts: Array<{ url: string; body: string }> = [];
    let list: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const path = u.replace(/^.*\/api\/v1/, '').split('?')[0];
      if (init?.method === 'POST') { posts.push({ url: path, body: String(init.body) }); if (path === '/org/instruct') list = [{ id: 'i1', kind: 'hold', text: 'Rain week', product: null, until: '2026-10-30', effect: { state: 'done', words: 'Held 3 messages already planned for 167 CSPs.', steps: [{ title: 'Found the CSPs it reaches', detail: '167 CSPs', lines: [] }] } }]; else list = []; return new Response(JSON.stringify({ reaches: 167, ok: true }), { status: 200 }); }
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      if (path === '/org/node') return new Response(JSON.stringify(DETAIL), { status: 200 });
      if (path === '/org/instructions') return new Response(JSON.stringify({ instructions: list }), { status: 200 });
      return new Response('{}', { status: 200 });
    }));
    render(<HierarchyPage />);
    const tree = await screen.findByTestId('hierarchy-tree');
    await userEvent.click(within(tree).getByText('Chandigarh'));
    const box = await screen.findByTestId('tell-agent');
    await userEvent.selectOptions(within(box).getByLabelText('Kind of instruction'), 'hold');
    await userEvent.type(within(box).getByLabelText('What to tell the agent'), 'Rain week');
    await userEvent.click(within(box).getByText('Give instruction'));
    expect(await within(box).findByText(/It reaches 167 CSPs/)).toBeTruthy();
    expect(JSON.parse(posts[0].body)).toMatchObject({ nodeId: 'c1', kind: 'hold', text: 'Rain week' });
    expect(await within(box).findByText(/Rain week/, { selector: '.hi-told-main' })).toBeTruthy();
    expect(await within(box).findByTestId('instruction-steps')).toBeTruthy();
    expect(within(box).getByText(/Held 3 messages already planned/)).toBeTruthy();
    await userEvent.click(within(box).getByLabelText('Withdraw i1'));
    expect(posts.at(-1)?.url).toBe('/org/instruct/withdraw');
  });
});

describe('the SBI scorecard card', () => {
  const SBI = {
    total: 100, first_grading: '2026-10-31', annexure_pending: true, fed: true,
    grades: [{ name: 'Platinum', min: 80 }, { name: 'Gold', min: 65 }, { name: 'Silver', min: 50 }, { name: 'Not Qualified', min: 0 }],
    params: [
      { key: 'activation', group: 'operational', name: 'CSP activation in the month', marks: 10, tara: 'yes', how: 'real activity per CSP' },
      { key: 'visits', group: 'operational', name: 'CSP visits by BC officials', marks: 10, tara: 'no', how: 'recorded in SBI\'s Visit App' },
    ],
    negative: [{ key: 'blacklisted', name: 'Blacklisted CSPs', rule: '1 CSP: -2; 2 or more: -3', max: -3, tara: 'no' }],
    marks_tara_can_measure: 44, marks_tara_cannot_measure: 56,
    schemes: [{ scheme: 'apy', name: 'APY', marks: 11, marks_at_stake: 7.47, factor: 1, sbi_budget_sep: 3999, tara_target_this_month: 3830, standing: { pct: 32.1, zone: 'red' } }],
    live: { inactive: { total: 542, over7: 77, over30: 56, over90: 43, pct30: 10.33, max_pct: 5, data_through: '2026-10-25', stale: false } },
    nominee: { active: true, days_left: 5, until_label: '31 Oct 2026', incentive_inr: 20, target_pct: 90 },
  };
  it('shows the marks, what TARA can and cannot measure, the inactive share against SBI\'s limit and the campaign', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      if (path === '/org/sbi') return new Response(JSON.stringify(SBI), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    render(<HierarchyPage />);
    const card = await screen.findByTestId('sbi-card');
    const text = card.textContent ?? '';
    expect(text).toContain('first grading on 2026-10-31 data');
    expect(text).toContain('Annexure I');
    expect(text).toContain('TARA can measure 44 marks');
    expect(text).toContain('56 marks are things TARA has no data for');
    expect(text).toContain('56 of 542 (10.33%) have had no transaction for over 30 days');
    expect(text).toContain('over the limit');
    expect(text).toContain('₹20 for every nominee updated in a BSBD account until 31 Oct 2026 (5 days left)');
    expect(within(card).getByText('CSP visits by BC officials')).toBeTruthy();
    expect(within(card).getAllByText('TARA cannot').length).toBe(2);
    expect(text).toContain('APY 11 marks, red (32.1%), weight 1');
  });
  it('shows the calendar the agents hold: what bank Saturdays and holidays did, the quiet days ahead, and what is not listed', async () => {
    const CAL = {
      as_of: Date.now(), note: 'Public holidays, festivals and bank closings.', fed: true, fed_at: Date.now(), agents_holding: 580, items: 2, usual_weekday_txns: 11950,
      kinds: [{ key: 'sunday', name: 'Sundays', ratio: 0.3, observed_days: 17, used: 'Rest day.' }, { key: 'sat_4th', name: '4th Saturday (banks closed)', ratio: 0.72, observed_days: 4, used: 'Projection counts it at 72% of an ordinary Saturday.' }],
      holidays: [{ date: '2026-10-20', name: 'Dussehra (Vijaya Dashami)', kind: 'festival', certain: false, source: 's', ratio: 0.44, observed_txns: 5292, past: true }],
      ahead: [{ date: '2026-11-28', weekday: 'Saturday', name: '4th Saturday (banks closed)', kind: 'bank_saturday', certain: true, factor: 0.72, note: null }, { date: '2026-12-25', weekday: 'Friday', name: 'Christmas', kind: 'national', certain: true, factor: 0.5, note: null }],
      declared: [], not_listed: ['State and regional festivals move with the moon.'], used_by: [{ who: 'Commission projection', how: 'Counts the remaining days with these factors.' }],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      if (path === '/org/calendar') return new Response(JSON.stringify(CAL), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    render(<HierarchyPage />);
    const card = await screen.findByTestId('calendar-card');
    const text = card.textContent ?? '';
    expect(text).toContain('held by 580 agents');
    expect(text).toContain('4th Saturday (banks closed)');
    expect(text).toContain('72% of a normal day');
    expect(text).toContain('Dussehra (Vijaya Dashami) (2026-10-20)44% of a normal day');
    expect(text).toContain('Christmas');
    expect(text).toContain('State and regional festivals move with the moon.');
  });
  it('stays hidden when the endpoint is not there', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      if (path === '/org/tree') return new Response(JSON.stringify(TREE), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
    render(<HierarchyPage />);
    await screen.findByTestId('hierarchy-tree');
    expect(screen.queryByTestId('sbi-card')).toBeNull();
  });
});
