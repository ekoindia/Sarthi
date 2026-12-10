import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import type { Commission } from '../CommissionPage';

let biz = 'b1';
vi.mock('../../entities/components/BusinessScopeBar', () => ({ useBusinessScope: () => ({ businessId: biz, picker: null }) }));
import { CommissionPage } from '../CommissionPage';

const RM = [{ rm: 'Vandana', estimate_inr: 3_800_000, actual_inr: null, error_pct: null }, { rm: 'Shiwani', estimate_inr: 2_300_000, actual_inr: null, error_pct: null }];
const OCT = {
  month: 'Oct-26', status: 'awaiting_actual', as_of: '2026-10-30', days_elapsed: 30, days_in_month: 31, accrued_inr: 8_100_000, projected_inr: 8_400_000, estimate_inr: 8_000_000, low_inr: 7_700_000, high_inr: 8_300_000,
  frozen_estimate_inr: 8_000_000, actual_inr: null, error_pct: null, actual_source: null, gap_to_target_inr: null, by_rm: [{ rm: 'Vandana', estimate_inr: 4_000_000, actual_inr: null, error_pct: null }], products: [], series: [], sheet: null,
  frozen_note: 'The estimate was frozen when the month ended.',
};
const DATA: Commission = {
  today: '2026-11-02', current_month: 'Nov-26', target_inr: 10_000_000, band_pct: 4, backtest: { month: 'Sep-26', error_pct: -0.73 },
  starting: {
    month: 'Nov-26', estimate_inr: 7_600_000, low_inr: 7_144_000, high_inr: 8_056_000, band_pct: 6, gap_to_target_inr: 2_400_000, by_rm: RM,
    from: { month: 'Oct-26', estimate_inr: 8_000_000, stable_inr: 4_000_000, activity_inr: 4_000_000, calendar_weight_before: 20, calendar_weight_now: 18, ratio: 0.9 },
  },
  months: [OCT as unknown as Commission['months'][number]],
  previous: {
    month: 'Oct-26', commission: OCT as unknown as Commission['months'][number],
    summary: {
      month: 'Oct-26', previous_month: 'Sep-26', days_with_data: 30, transactions: { value: 303_519, previous: 305_965, change_pct: -0.8 }, gtv_inr: { value: 2_324_247_277, previous: 2_400_000_000, change_pct: -3.2 }, active_csps: 537,
      schemes: [{ scheme: 'PMJDY', value: 2760, previous: 5113, change_pct: -46 }, { scheme: 'APY', value: 998, previous: 1230, change_pct: -18.9 }],
      by_rm: [{ rm: 'Vandana', csps: 193, txns: 146_100 }, { rm: 'Shiwani', csps: 183, txns: 89_509 }],
      plan: { csps: 540, target_txns: 374_437, done_txns: 303_519, done_pct: 81.1, target_inr: 10_000_000 },
    },
  },
  accuracy: [{ month: 'Sep-26', estimate_inr: 8_270_460, actual_inr: 8_331_188, error_pct: -0.73 }],
};

const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
const stub = (handler: (path: string, init?: RequestInit) => Promise<Response>) => vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => handler(String(url).replace(/^.*\/api\/v1/, '').split('?')[0], init)));
afterEach(() => vi.unstubAllGlobals());

describe('CommissionPage', () => {
  it('leads with November: the expected commission, the range, the gap to the target, and how the starting estimate is worked out from October and the calendar', async () => {
    biz = 'cm-1';
    stub(async (path) => (path === '/commission' ? ok(DATA) : ok({}, 404)));
    render(<CommissionPage />);
    const cur = await screen.findByTestId('cm-current');
    expect(cur.textContent).toContain('November 2026');
    expect(within(cur).getByTestId('cm-estimate').textContent).toBe('₹76,00,000');
    expect(cur.textContent).toContain('Starting estimate');
    expect(cur.textContent).toContain('Short of the target by');
    expect(cur.textContent).toContain('₹24,00,000');
    const how = within(cur).getByTestId('cm-how');
    expect(how.textContent).toContain('₹40,00,000 + ₹40,00,000 × 0.9 = ₹76,00,000');
    expect(how.textContent).toContain('18 against 20');
    expect(cur.textContent).toContain('Vandana');
  });

  it('summarises October as a closed month: the frozen estimate waiting for the real sheet, activity against September, the plan result and each RM', async () => {
    biz = 'cm-2';
    stub(async (path) => (path === '/commission' ? ok(DATA) : ok({}, 404)));
    render(<CommissionPage />);
    const prev = await screen.findByTestId('cm-previous');
    expect(prev.textContent).toContain('October 2026: summary');
    expect(prev.textContent).toContain("Waiting for SBI's commission sheet");
    expect(within(prev).getByTestId('cm-prev-estimate').textContent).toBe('₹80,00,000');
    expect(within(prev).getByTestId('cm-prev-actual').textContent).toBe('Not yet');
    const act = within(prev).getByTestId('cm-prev-activity');
    expect(act.textContent).toContain('3,03,519');
    expect(act.textContent).toContain('-0.8% on September 2026');
    expect(act.textContent).toContain('81.1%');
    expect(prev.textContent).toContain('PMJDY');
    expect(prev.textContent).toContain('-46%');
    expect(screen.getByTestId('cm-accuracy').textContent).toContain('0.73% below the actual');
  });

  it('a sheet is checked first (columns used, total, estimate against actual, each RM) and saved only when confirmed; then October shows the real figure beside the estimate', async () => {
    biz = 'cm-3';
    let saved = false;
    const PREVIEW = {
      ok: true, month: 'Oct-26', filename: 'oct.csv', mapping: { code: 'CSP Code', commission: 'Commission', product: 'Product', month: null }, rows: 5, csps: 5, skipped: 0, total_inr: 8_100_000, estimate_inr: 8_000_000, error_pct: -1.23, unmapped_csps: 0,
      by_rm: [{ rm: 'Vandana', estimate_inr: 4_000_000, actual_inr: 4_200_000, error_pct: -4.76 }],
    };
    const POSTED = { ...DATA, previous: { ...DATA.previous, commission: { ...OCT, status: 'posted', actual_inr: 8_100_000, error_pct: -1.23, actual_source: 'sheet' } } };
    stub(async (path) => {
      if (path === '/commission') return ok(saved ? POSTED : DATA);
      if (path === '/commission/sheet/preview') return ok(PREVIEW);
      if (path === '/commission/sheet') { saved = true; return ok({ ...PREVIEW, saved: true }); }
      return ok({}, 404);
    });
    render(<CommissionPage />);
    const up = await screen.findByTestId('cm-upload');
    const file = new File(['CSP Code,Product,Commission\nC1,APY,100\n'], 'oct.csv', { type: 'text/csv' });
    fireEvent.change(within(up).getByTestId('cm-file'), { target: { files: [file] } });
    const pv = await screen.findByTestId('cm-preview');
    expect(pv.textContent).toContain('₹81,00,000');
    expect(pv.textContent).toContain('1.23% below the actual');
    expect(pv.textContent).toContain('CSP Code');
    expect(saved).toBe(false);
    fireEvent.click(within(pv).getByTestId('cm-save'));
    await waitFor(() => expect(saved).toBe(true));
    await waitFor(() => expect(screen.getByTestId('cm-prev-actual').textContent).toBe('₹81,00,000'));
    expect(screen.getByTestId('cm-previous').textContent).toContain('Real sheet in (uploaded)');
    expect(screen.queryByTestId('cm-upload')).toBeNull();
  });

  it('a sheet it cannot read says which headings it saw', async () => {
    biz = 'cm-4';
    stub(async (path) => (path === '/commission' ? ok(DATA) : path === '/commission/sheet/preview' ? ok({ ok: false, error: 'Could not find a CSP code column and a commission column in the first rows of the sheet.', headings: ['Name', 'Phone'] }) : ok({}, 404)));
    render(<CommissionPage />);
    const up = await screen.findByTestId('cm-upload');
    fireEvent.change(within(up).getByTestId('cm-file'), { target: { files: [new File(['x'], 'bad.csv')] } });
    const err = await screen.findByTestId('cm-up-error');
    expect(err.textContent).toContain('Name, Phone');
  });

  it('once November has data it shows the running month with the curve, not a starting estimate', async () => {
    biz = 'cm-5';
    const RUN = { ...OCT, month: 'Nov-26', status: 'running', as_of: '2026-11-03', days_elapsed: 3, days_in_month: 30, accrued_inr: 790_000, projected_inr: 7_900_000, estimate_inr: 7_900_000, low_inr: 7_584_000, high_inr: 8_216_000, frozen_estimate_inr: null, gap_to_target_inr: 2_100_000,
      series: [{ date: '2026-11-01', accrued_inr: 250_000, projected_inr: 7_900_000, day_inr: 250_000 }, { date: '2026-11-02', accrued_inr: 520_000, projected_inr: 7_900_000, day_inr: 270_000 }, { date: '2026-11-03', accrued_inr: 790_000, projected_inr: 7_900_000, day_inr: 270_000 }] };
    stub(async (path) => (path === '/commission' ? ok({ ...DATA, starting: null, months: [RUN, OCT] }) : ok({}, 404)));
    render(<CommissionPage />);
    const cur = await screen.findByTestId('cm-current');
    expect(cur.textContent).toContain('Counted to 3 Nov · day 3 of 30');
    expect(within(cur).getByTestId('cm-estimate').textContent).toBe('₹79,00,000');
    expect(within(cur).getByTestId('cm-curve')).toBeTruthy();
    expect(within(cur).queryByTestId('cm-how')).toBeNull();
  });
});

describe('CommissionPage rollover', () => {
  it('shows an older month that is still waiting for its sheet, with its own upload, after the month has changed', async () => {
    biz = 'cm-6';
    const NOV = { ...OCT, month: 'Nov-26', frozen_estimate_inr: 8_100_000, estimate_inr: 8_100_000 };
    stub(async (path) => (path === '/commission' ? ok({ ...DATA, current_month: 'Dec-26', previous: { month: 'Nov-26', commission: NOV, summary: { ...DATA.previous.summary, month: 'Nov-26', previous_month: 'Oct-26' } }, awaiting: [OCT], starting: { ...DATA.starting, month: 'Dec-26', from: { ...DATA.starting!.from, month: 'Nov-26' } } }) : ok({}, 404)));
    render(<CommissionPage />);
    const cur = await screen.findByTestId('cm-current');
    expect(cur.textContent).toContain('December 2026');
    expect(screen.getByTestId('cm-previous').textContent).toContain('November 2026: summary');
    const old = screen.getByTestId('cm-awaiting-Oct-26');
    expect(old.textContent).toContain("October 2026: still waiting for SBI's sheet");
    expect(within(old).getByTestId('cm-file')).toBeTruthy();
  });
});
