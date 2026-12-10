import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { EarnedBreakdown } from '../components/CommissionDrivers';

describe('EarnedBreakdown', () => {
  it('lists every component with its rupees, biggest first', () => {
    const { getByTestId } = render(<EarnedBreakdown asOf="25 November" earned={{ total_inr: 7100000, days: 25, days_in_month: 30, parts: [
      { key: 'abm', label: 'Balance (ABM) commission', inr: 1000000, reason: 'x' },
      { key: 'txn', label: 'Transaction commission', inr: 5000000, reason: 'y' },
      { key: 'enrol', label: 'Insurance and pension enrolments', inr: 1100000, reason: 'z' },
    ] }} />);
    const t = getByTestId('cc-earned').textContent ?? '';
    expect(t).toContain('₹71.0 lakh');
    expect(t.indexOf('Transaction commission')).toBeLessThan(t.indexOf('Balance (ABM)'));
    expect(t).toContain('not the bank');
  });
  it('says so when the breakdown is not ready', () => {
    const { getByTestId } = render(<EarnedBreakdown earned={null} />);
    expect(getByTestId('cc-earned').textContent).toContain('not ready yet');
  });
});
