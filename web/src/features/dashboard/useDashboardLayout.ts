import { useCallback, useState } from 'react';

/** The parts of the main Dashboard a person can switch off. What they hide is remembered in this browser. */
export const DASHBOARD_PARTS: Array<{ key: string; label: string; help: string }> = [
  { key: 'sbi', label: 'SBI news, plans and weather', help: 'The card with SBI news, SBI\'s plans and the weather where the CSPs are' },
  { key: 'sbi_news', label: '↳ SBI news', help: 'Strikes, outages, rule and payment changes, holidays, fraud notices' },
  { key: 'sbi_weather', label: '↳ Weather', help: 'Rain and warnings in the districts where the CSPs are' },
  { key: 'sbi_plans', label: '↳ SBI\'s plans', help: 'BC review and EASE 9.0 grading, inactive CSPs' },
  { key: 'usage', label: 'Usage and cost cards', help: 'This month\'s WhatsApp, email, calls and cost' },
  { key: 'metrics', label: 'Number tiles with charts', help: 'Transactions, enrolments, commission and more: click one for its chart' },
  { key: 'products', label: 'Products and their projection', help: 'Every product: target, so far, pace, where the month ends' },
  { key: 'hero', label: 'Month progress', help: 'The two big cards: earned so far and heading for' },
  { key: 'floor', label: 'Agent floor', help: 'The animated view of the agents at work' },
  { key: 'tiles', label: 'Call and message tiles', help: 'The row of small numbers under the month cards' },
  { key: 'push', label: 'How we are pushing to ₹1 crore', help: 'Where the rest of the goal could come from' },
  { key: 'estimate', label: 'Day-by-day estimate', help: 'The commission forecast, day by day' },
  { key: 'rms', label: 'Relationship managers', help: 'Each RM\'s calls and targets' },
  { key: 'attention', label: 'Needs attention', help: 'Partners and problems to look at' },
  { key: 'more', label: 'More detail', help: 'Today\'s brief, goals, trends and agent activity' },
];

const KEY = 'tara.dashboard.hidden';
const read = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

export function useDashboardLayout() {
  const [hidden, setHidden] = useState<string[]>(read);
  const save = (next: string[]) => {
    setHidden(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* not remembering is fine */ }
  };
  const toggle = useCallback((key: string) => save(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]), [hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = useCallback(() => save([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  const shows = (key: string) => !hidden.includes(key);
  return { hidden, shows, toggle, reset };
}
