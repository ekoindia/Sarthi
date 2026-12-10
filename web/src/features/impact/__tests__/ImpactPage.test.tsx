import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// the api layer remembers a GET per address, so each case asks as a different business
let biz = 'b1';
vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: biz, picker: null }) }));
import { ImpactPage } from '../ImpactPage';

const lane = (over: Record<string, unknown>) => ({
  lane: 'tara_rm', name: 'TARA + RM', verdict: 'helping', confidence: 'high', headline: 'TARA + RM: an RM call on top of TARA is adding about +4.2 points in transactions.',
  csps: 383, share_of_csps: 70.7, share_of_txns: 80, txns_pre: 180000, txns_post: 194000, enrol_pre: 5000, enrol_post: 4400, txn_change_pct: 7.9, enrol_change_pct: -12.8, adv_txn_pts: 4.5, adv_enrol_pts: 3.9,
  avg_msgs: 20, avg_rm_plans: 2.1, rm_recorded_share: 5, dormant_share: 2, avg_pre_txns: 470,
  movers: { up: [{ code: '1A850001', name: 'Asha Devi', before: 100, now: 400, change: 300 }], down: [{ code: '1A850002', name: 'Bhola Ram', before: 900, now: 200, change: -700 }] },
  reasons: [{ tone: 'good', title: 'What the RM call adds', text: 'Inside each size group the RM-called CSPs did better. The sign is the same in 5 of 5 size groups.' }, { tone: 'warn', title: 'What could make this misleading', text: 'RM lists favour the biggest CSPs.' }],
  ...over,
});
const IMPACT = {
  available: true, as_of: '2026-10-25', computed_at: Date.now(), window_days: 14,
  summary: { tara_pct: -2.1, rm_adds_pts: 4.2, tara_rm_pct: 2.1, sentence: 'Since TARA began messaging, activity per working day is -2.1%. An RM call on top of TARA is worth about +4.2 points. So TARA alone is about -2.1% and TARA with an RM about +2.1%.', caution: 'These are estimates, not an experiment.' },
  network: { csps: 542, txns_pre: 262985, txns_post: 254066, txn_change_pct: -3.4, enrol_change_pct: -16.7 },
  lanes: [
    lane({ lane: 'tara_only', name: 'TARA alone', verdict: 'no_effect', confidence: 'low', headline: 'TARA alone: per working day, transactions are -2.1% since TARA began messaging on 2026-08-26. A before-and-after, not proof.', csps: 117, share_of_csps: 21.6, txn_change_pct: 3, adv_txn_pts: 6.4,
      reasons: [{ tone: 'warn', title: 'Why TARA\'s own effect cannot be proved', text: '96% of CSPs got a message, so there is no untouched group.' }] }),
    lane({ plain: 'An RM call on top of TARA adds +4.2 points over matched CSPs (range +1.8 to +6.5), more than chance.' }),
    lane({ lane: 'rm_only', name: 'RM alone', verdict: 'unknown', confidence: 'low', headline: 'RM alone (29 CSPs): too few and too different to judge.', csps: 29 }),
    lane({ lane: 'neither', name: 'Neither', verdict: 'unknown', confidence: 'low', headline: 'Neither (13 CSPs): too few and too different to judge.', csps: 13 }),
  ],
  assumptions: ['A CSP on an RM list is counted as called.'],
  history: [{ as_of: '2026-10-24', lane: 'tara_rm', adv_txn_pts: 3.9, verdict: 'helping', change_pct: 7 }, { as_of: '2026-10-25', lane: 'tara_rm', adv_txn_pts: 4.5, verdict: 'helping', change_pct: 7.9 }],
};

const WORKING = [
  { title: 'What we looked at', facts: [{ label: 'Judged window', value: '2026-10-12 to 2026-10-25', note: 'the last 14 days of data' }] },
  { title: 'Who is in this group', table: { head: ['Group', 'Rule', 'CSPs', 'Share'], rows: [['TARA + RM  (this one)', 'A TARA message or AI call, and also on an RM call list', '383', '70.7%']] } },
  { title: 'How an RM call is separated from TARA', table: { head: ['Size (earlier txns each)', 'Trend', 'With RM', 'TARA only', 'Used'], rows: [['Size 1 (507 to 2,350)', 'steady', '82', '27', 'yes'], ['Size 2 (273 to 505)', 'slipping', '3', '0', 'no: needs at least 8 CSPs on each side; has 3 with an RM call and 0 with TARA only']] },
    formula: 'Weighted average: (+4.1% × 72,645) ÷ 72,645 = +4.1 pts',
    checks: [{ test: 'Groups with enough CSPs on both sides', value: '5', needed: 'at least 3', pass: true }, { test: 'Size of the difference', value: '+1.1 pts', needed: 'at least 1.5 points either way', pass: false }],
    note: 'Verdict: helping.' },
];
const WITH_WORKING = {
  ...IMPACT,
  summary: { ...IMPACT.summary, thresholds: { chance_draws: 1000, chance_level: 95, window_days: 14, min_group: 8, min_control: 30, effect_pts: 1.5, before_after_pct: 3 }, working: [{ title: 'How the headline is built', facts: [{ label: 'TARA alone', value: '-2.1%' }, { label: 'TARA + RM', value: '+2.1%', note: '-2.1% + (+4.2 pts) = +2.1%' }], note: 'adding them is a rough guide' }] },
  lanes: IMPACT.lanes.map((l) => (l.lane === 'tara_rm' ? { ...l, working: WORKING } : l)),
};

afterEach(() => vi.unstubAllGlobals());
const stub = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
  return new Response(path === '/org/impact' ? JSON.stringify(body) : '{}', { status: path === '/org/impact' ? 200 : 404 });
}));

describe('ImpactPage plain verdict', () => {
  it('says what each group\'s verdict means in one sentence with the numbers, and calls an unproven effect "Not proven"', async () => {
    biz = 'b-plain';
    stub(IMPACT);
    render(<ImpactPage />);
    const sentence = await screen.findByTestId('plain-tara_rm');
    expect(sentence.textContent).toContain('adds +4.2 points over matched CSPs');
    expect(sentence.textContent).toContain('more than chance');
    expect(screen.queryByText('No visible lift')).toBeNull();
    expect(within(screen.getByTestId('im-detail')).getByText(/adds \+4\.2 points over matched CSPs/)).toBeInTheDocument();
  });
});

describe('ImpactPage working', () => {
  it('opens the full working of a group on a click: what was looked at, who is in it, the groups compared with their numbers and why some were skipped, the formula and the pass or fail checks', async () => {
    biz = 'b-working';
    stub(WITH_WORKING);
    render(<ImpactPage />);
    const detail = await screen.findByTestId('im-detail');
    const w = within(detail).getByTestId('im-working');
    expect(w.textContent).toContain('What we looked at');
    expect(w.textContent).toContain('2026-10-12 to 2026-10-25');
    expect(w.textContent).toContain('Who is in this group');
    expect(w.textContent).toContain('How an RM call is separated from TARA');
    expect(w.textContent).toContain('Size 1 (507 to 2,350)');
    expect(w.textContent).toContain('no: needs at least 8 CSPs on each side; has 3 with an RM call and 0 with TARA only');
    expect(w.textContent).toContain('Weighted average: (+4.1% × 72,645) ÷ 72,645 = +4.1 pts');
    const checks = within(w).getByLabelText('Checks');
    expect(within(checks).getByLabelText('passed')).toBeInTheDocument();
    expect(within(checks).getByLabelText('not met')).toBeInTheDocument();
    expect(checks.textContent).toContain('needs at least 1.5 points either way');
    // the steps are numbered in order
    expect([...w.querySelectorAll('.im-step-n')].map((e) => e.textContent)).toEqual(['1', '2', '3']);
  });

  it('the headline says how it is worked out, with the settings behind it', async () => {
    biz = 'b-how';
    stub(WITH_WORKING);
    render(<ImpactPage />);
    const how = await screen.findByTestId('im-how');
    expect(how.textContent).toContain('How the headline is built');
    expect(how.textContent).toContain('-2.1% + (+4.2 pts) = +2.1%');
    expect(how.textContent).toContain('a window of 14 days');
    expect(how.textContent).toContain('8+ CSPs on each side');
    expect(how.textContent).toContain('re-drawn at random 1,000 times');
  });
});

describe('ImpactPage', () => {
  it('shows what TARA alone and TARA + RM are each estimated to do, four groups with a verdict and confidence, and the reasons on a click', async () => {
    stub(IMPACT);
    render(<ImpactPage />);
    const hero = await screen.findByTestId('im-summary');
    expect(hero.textContent).toContain('TARA alone');
    expect(hero.textContent).toContain('-2.1%');
    expect(hero.textContent).toContain('+4.2 pts');
    expect(hero.textContent).toContain('TARA + RM');
    expect(hero.textContent).toContain('+2.1%');
    expect(hero.textContent).toContain('not an experiment');
    expect(hero.textContent).toContain('Updated daily');

    for (const k of ['tara_only', 'tara_rm', 'rm_only', 'neither']) expect(screen.getByTestId(`lane-${k}`)).toBeInTheDocument();
    expect(within(screen.getByTestId('lane-tara_rm')).getByText('Helping')).toBeInTheDocument();
    expect(within(screen.getByTestId('lane-tara_only')).getByText('Not proven')).toBeInTheDocument();
    expect(within(screen.getByTestId('lane-rm_only')).getByText('Cannot tell')).toBeInTheDocument();
    expect(screen.getByTestId('lane-tara_rm').getAttribute('aria-selected')).toBe('true');

    // TARA + RM opens first: its reasons are on the page, with the selection caveat
    const detail = screen.getByTestId('im-detail');
    expect(detail.textContent).toContain('What the RM call adds');
    expect(detail.textContent).toContain('What could make this misleading');
    expect(detail.textContent).toContain('Asha Devi');
    expect(detail.textContent).toContain('Bhola Ram');

    await userEvent.click(screen.getByTestId('lane-tara_only'));
    expect(screen.getByTestId('im-detail').textContent).toContain('no untouched group');
    expect(screen.getByTestId('lane-tara_only').getAttribute('aria-selected')).toBe('true');
  });

  it('says plainly when there is nothing to judge, and when the history is too short for a trend', async () => {
    biz = 'b2';
    stub({ available: false, reason: 'No daily numbers have arrived yet, so there is nothing to judge.' });
    const { unmount } = render(<ImpactPage />);
    expect(await screen.findByText(/nothing to judge/)).toBeInTheDocument();
    unmount();
    biz = 'b3';
    stub({ ...IMPACT, history: [] });
    render(<ImpactPage />);
    expect(await screen.findByTestId('im-trend-empty')).toBeInTheDocument();
  });
});

describe('ImpactPage three groups', () => {
  it('compares TARA alone, TARA + RM and RM alone over the same days, with no dates, and takes the TARA + RM change apart into market, TARA and RM', async () => {
    biz = 'b-groups';
    const params = (t: number, nt: number) => [{ key: 't', label: 'Transactions', change_pct: t, network_pct: nt, vs_network_pts: Math.round((t - nt) * 10) / 10 }, { key: 'e', label: 'Enrolments', change_pct: -10, network_pct: -16, vs_network_pts: 6 }];
    stub({
      ...IMPACT,
      eras: { first_tara: '2026-09-23', first_rm: '2026-10-06', periods: [], months: [{ month: '2026-10', working_days: 26, txns_per_day: 11173, gtv_cr_per_day: 8.77, enrol_per_day: 445.6, active_per_day: 403, commission_inr: null, partial: false }], rm_alone: { available: false, csps: 16, reason: 'x' }, rm_recorded_share: 3.8, caution: 'Festivals.' },
      groups: [
        { lane: 'tara_only', name: 'TARA alone', csps: 186, share_of_csps: 34.3, params: params(-22.8, -22), tone: 'mute', tone_word: 'About the same as the network', plain: '186 CSPs (34.3% of all). Their transactions went 47,574 to 36,733 (-22.8%) against -22% for the whole network, so about the same as everyone.' },
        { lane: 'tara_rm', name: 'TARA + RM', csps: 338, share_of_csps: 62.4, params: params(-21.6, -22), tone: 'mute', tone_word: 'About the same as the network', plain: '338 CSPs (62.4% of all). Taking apart the -21.5% of matched CSPs that got both.',
          breakdown: { sample: '8 size-and-trend groups', total_pct: -21.5, parts: [
            { key: 'market', label: 'Market, season and festivals', pts: -22, text: 'what every CSP got' },
            { key: 'tara', label: 'TARA', pts: -0.5, text: 'beyond the network' },
            { key: 'rm', label: 'RM call on top', pts: 1, text: 'extra from the call', ci_low: -1.8, ci_high: 3.5, significant: false }] } },
        { lane: 'rm_only', name: 'RM alone', csps: 16, share_of_csps: 3, params: params(0, -22), tone: 'mute', tone_word: 'Too few to judge', plain: 'Only 16 CSPs (30+ are needed). RM calls reach only CSPs that TARA also messages, so an RM acting alone cannot be separated.' },
      ],
    });
    render(<ImpactPage />);
    const sec = await screen.findByTestId('im-eras');
    expect(within(sec).getByTestId('group-tara_only-plain').textContent).toContain('186 CSPs');
    expect(within(sec).getByTestId('group-rm_only').textContent).toContain('Too few to judge');
    const bd = within(sec).getByTestId('im-breakdown');
    expect(within(bd).getByTestId('part-market').textContent).toContain('-22 pts');
    expect(within(bd).getByTestId('part-tara').textContent).toContain('-0.5 pts');
    expect(within(bd).getByTestId('part-rm').textContent).toContain('+1 pts');
    expect(within(bd).getByTestId('part-rm').textContent).toContain('could be luck');
    expect(within(sec).getByTestId('group-tara_rm-e').textContent).toContain('+6 pts');
    expect(sec.textContent).not.toMatch(/20\d\d-\d\d-\d\d/);
    expect(sec.textContent).not.toContain('from 6 Oct');
    expect(within(sec).getByTestId('im-months').textContent).toContain('not posted yet');
  });
});
