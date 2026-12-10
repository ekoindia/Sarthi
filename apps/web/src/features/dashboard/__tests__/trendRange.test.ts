import { describe, expect, it } from 'vitest';
import { trendRange } from '../components/CommandCenter';

describe('trendRange', () => {
  it('is never narrower than 1% either side', () => {
    const r = trendRange(8_410_000, [{ month: 'Sep-26', error_pct: -0.73 }, { month: 'Oct-26', error_pct: -0.62 }]);
    expect(r.low).toBeCloseTo(8_410_000 * 0.99, -2);
    expect(r.high).toBeCloseTo(8_410_000 * 1.01, -2);
    expect(r.note).toContain('Sep -0.7%');
  });
  it('widens to a past month that was further off', () => {
    const r = trendRange(8_000_000, [{ month: 'Aug-26', error_pct: -3 }, { month: 'Sep-26', error_pct: 2 }]);
    expect(r.high).toBeCloseTo(8_000_000 / 0.97, -2);
    expect(r.low).toBeCloseTo(8_000_000 / 1.02, -2);
  });
  it('still gives a range when there is no history', () => {
    const r = trendRange(8_000_000, []);
    expect(r.low).toBeCloseTo(7_920_000, -2);
    expect(r.note).toContain('no past month');
  });
});
