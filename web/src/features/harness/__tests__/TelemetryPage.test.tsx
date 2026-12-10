import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: 'b1', picker: null }) }));
import { TelemetryPage } from '../TelemetryPage';

const NOW = Date.parse('2026-10-26T12:00:00Z');
const days = Array.from({ length: 14 }, (_, i) => `2026-10-${String(13 + i).padStart(2, '0')}`);
const TEL = {
  as_of: NOW, today: '2026-10-26',
  headline: { jobs_ok: 9, jobs_total: 11, jobs_with_problem: 2, critical: 0, warnings: 1, last_send: { date: '2026-10-26', sent: 903, failed: 0 }, held: 0 },
  running: { jobs: [
    { key: 'growth', name: 'Growth scoring', when: 'Daily', state: 'ok', last_started: NOW - 2 * 3600e3, last_finished: NOW - 2 * 3600e3 + 1200, duration_ms: 1200, runs_7d: 7, failed_7d: 0 },
    { key: 'rmplan', name: 'RM plan', when: 'Daily about 11:40 IST', state: 'failed', last_started: NOW - 3600e3, last_finished: NOW - 3600e3 + 500, duration_ms: 500, runs_7d: 7, failed_7d: 1 },
    { key: 'forecast', name: 'Commission forecast', when: 'Daily', state: 'late', last_started: NOW - 60 * 3600e3, last_finished: NOW - 60 * 3600e3 + 900, duration_ms: 900, runs_7d: 4, failed_7d: 0, late_by_hours: 34.5 },
  ] },
  did: {
    days, sends: [{ channel: 'whatsapp', series: days.map((d) => ({ date: d, claimed: 900, sent: 890, failed: 2 })) }, { channel: 'email', series: days.map((d) => ({ date: d, claimed: 300, sent: 290, failed: 9 })) }],
    rm: days.map((d) => ({ date: d, planned: 150, worked: 20 })), today_nudges: [{ status: 'included_in_export', n: 2435 }, { status: 'send_failed', n: 255 }], login_calls: [{ status: 'queued', n: 639 }, { status: 'failed', n: 500 }],
  },
  worked: {
    outcome: { as_of: '2026-10-26', messages_sent: 30104, messages_failed: 25847, matured: 21538, acted: 7270, acted_pct: 33.8, base_windows: 19237, base_acted: 9235, base_pct: 48, lift_points: -14.2 },
    rm_outcomes: [{ status: 'done', n: 93 }, { status: 'unreachable', n: 14 }], voice: { handed_over: 1139, results: 0, questions: 0 },
  },
  right: { open: [{ check_key: 'k', severity: 'warn', title: '10.33% of CSPs have had no transaction for over 30 days', first_seen_at: NOW - 3 * 3600e3, last_seen_at: NOW }], resolved_7d: 29, held: { n: 0, attempts: 0 }, sync_issues: [{ kind: 'junk_partner', n: 12 }] },
};

afterEach(() => vi.unstubAllGlobals());

const WITH_PROMISES = {
  ...TEL,
  running: { jobs: [{ ...TEL.running.jobs[0], p50_ms: 1100, p95_ms: 4200, timed_runs: 30 }] },
  slos: [
    { key: 'data', name: 'Data in', promise: 'The SBI daily copy has finished by 10:30 am', target_pct: 95, good: 13, total: 14, pct: 92.9, status: 'breached', budget: { allowed: 0, used: 1, left: -1 }, days: days.map((d, i) => ({ date: d, ok: i === 3 ? false : true })) },
    { key: 'delivery', name: 'Messages delivered', promise: '99 of every 100 messages tried are sent', target_pct: 99, good: 990, total: 1000, pct: 99, status: 'at_risk', budget: { allowed: 10, used: 10, left: 0 }, days: days.map((d) => ({ date: d, ok: null })) },
  ],
  right: { ...TEL.right, open: [{ ...TEL.right.open[0], owner: 'Operations (the rack server)', runbook: ['Open the sender log on the rack.', 'Run the sender by hand once fixed.'] }] },
};

describe('TelemetryPage promises, timings and runbooks', () => {
  it('shows each promise with its target and misses left, the usual and slow run times of a job, and who to ask and what to check under an alert', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      return new Response(path === '/org/telemetry' ? JSON.stringify(WITH_PROMISES) : '{}', { status: path === '/org/telemetry' ? 200 : 404 });
    }));
    render(<TelemetryPage />);
    const data = await screen.findByTestId('slo-data');
    expect(data.textContent).toContain('Broken');
    expect(data.textContent).toContain('92.9%');
    expect(data.textContent).toContain('target 95%');
    expect(data.textContent).toContain('1 over the allowed 0 misses');
    const delivery = screen.getByTestId('slo-delivery');
    expect(delivery.textContent).toContain('At risk');
    expect(delivery.textContent).toContain('0 of 10 allowed misses left');
    expect(within(screen.getByTestId('job-growth')).getByText('1.1 s / 4.2 s')).toBeInTheDocument();
    const right = screen.getByTestId('tl-right');
    expect(right.textContent).toContain('Operations (the rack server)');
    expect(right.textContent).toContain('Run the sender by hand once fixed.');
  });
});

describe('TelemetryPage', () => {
  it('answers the four questions with the live readings, and says plainly when something is late, failed or has no result', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      return new Response(path === '/org/telemetry' ? JSON.stringify(TEL) : '{}', { status: path === '/org/telemetry' ? 200 : 404 });
    }));
    render(<TelemetryPage />);
    const head = await screen.findByTestId('tl-headline');
    expect(head.textContent).toContain('9 of 11');
    expect(head.textContent).toContain('2 late, failed or stuck');
    expect(head.textContent).toContain('903 sent');

    const running = within(screen.getByTestId('tl-running'));
    expect(within(screen.getByTestId('job-growth')).getByText('Running')).toBeInTheDocument();
    expect(within(screen.getByTestId('job-rmplan')).getByText('Failed')).toBeInTheDocument();
    expect(within(screen.getByTestId('job-forecast')).getByText('Late')).toBeInTheDocument();
    expect(running.getByText('34.5 h overdue')).toBeInTheDocument();

    const did = screen.getByTestId('tl-did');
    expect(within(did).getByTestId('chart-WhatsApp')).toBeInTheDocument();
    expect(within(did).getByTestId('chart-RM calls')).toBeInTheDocument();
    expect(did.textContent).toContain('255 failed to send');
    expect(did.textContent).toContain('639 handed over');

    const worked = screen.getByTestId('tl-worked');
    expect(within(worked).getByTestId('tl-outcome').textContent).toContain('-14.2 points');
    expect(worked.textContent).toContain('acted less often in the week after a message');
    expect(worked.textContent).toContain('nothing has come back');

    const right = screen.getByTestId('tl-right');
    expect(right.textContent).toContain('10.33% of CSPs have had no transaction for over 30 days');
    expect(right.textContent).toContain('29 problems fixed in the last 7 days');
    expect(right.textContent).toContain('junk partners');
  });

  it('says when it cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 })));
    render(<TelemetryPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('TelemetryPage: what you told the agents', () => {
  it('shows each message written to a shared agent: who decided, what was decided, what was passed down, how it was applied', async () => {
    const WITH_TOLD = { ...TEL, told: [
      { at: NOW - 600e3, agent: 'Lucknow', message: 'push for pmjdy in lucknow lho', decided_by: 'ai', action: 'focus', product: 'pmjdy', until: null, reason: 'You asked for a push on PMJDY.', latency_ms: 7000, error: null, passed_down: 'Push PMJDY harder across the Lucknow LHO.', instruction_status: 'active', state: 'done', applied: 111, csps: 111, outcome: 'Re-planned 111 goals; their plan now pushes this product first.', steps: [{ title: 'Found the CSPs it reaches', detail: '111 CSPs under Lucknow' }] },
      { at: NOW - 3600e3, agent: 'Chandigarh', message: 'hold', decided_by: 'ai_failed', action: null, product: null, until: null, reason: null, latency_ms: 150000, error: 'the Claude CLI took too long', passed_down: null, instruction_status: null, state: null, applied: null, csps: null, outcome: null, steps: [] },
    ] };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, '').split('?')[0];
      return new Response(path === '/org/telemetry' ? JSON.stringify(WITH_TOLD) : '{}', { status: path === '/org/telemetry' ? 200 : 404 });
    }));
    render(<TelemetryPage />);
    const told = await screen.findByTestId('tl-told');
    expect(told.textContent).toContain('push for pmjdy in lucknow lho');
    expect(told.textContent).toContain('Decided by the AI');
    expect(told.textContent).toContain('focus PMJDY');
    expect(told.textContent).toContain('Push PMJDY harder across the Lucknow LHO.');
    expect(told.textContent).toContain('111 done across 111 CSPs');
    expect(told.textContent).toContain('Found the CSPs it reaches');
    expect(told.textContent).toContain('AI not reached: word rules used');
    expect(told.textContent).toContain('the Claude CLI took too long');
  });
});
