import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PillarsView, type Pillar } from '../PillarsView';

const PILLARS: Pillar[] = [
  { key: 'see', title: 'What TARA can see', question: 'Which data and context does it get?', blurb: 'An agent can only be as right as what it is given.', tally: { live: 1, partial: 0, not_yet: 1 },
    items: [
      { key: 'daily', name: 'SBI daily report (the dashboard database)', status: 'live', what: 'Transactions per CSP per day.', where: 'Copied in daily at 09:50 IST', live: [{ label: 'rows', value: '63,706' }, { label: 'newest day', value: '2026-10-25' }] },
      { key: 'blind', name: 'What TARA cannot see', status: 'not_yet', what: 'The cause of a quiet day.', where: 'No source yet', live: [] },
    ] },
  { key: 'may', title: 'What TARA may do', question: 'Which limits does it work inside?', blurb: 'Rules in code.', tally: { live: 1, partial: 0, not_yet: 0 },
    items: [{ key: 'frequency', name: 'At most 3 messages per CSP in 7 days', status: 'live', what: 'Counted across all goals.', where: 'Plan gate', live: [{ label: 'cap', value: '3 / 7 days' }] }] },
  { key: 'stops', title: 'What stops a wrong action', question: 'Which checks run?', blurb: 'Gates.', tally: { live: 0, partial: 1, not_yet: 0 },
    items: [{ key: 'review', name: 'Plans to review', status: 'partial', what: 'No approval for calls yet.', where: 'Agents', live: [] }] },
  { key: 'remembers', title: 'What TARA remembers', question: 'What is kept?', blurb: 'Memory.', tally: { live: 1, partial: 0, not_yet: 0 },
    items: [{ key: 'mem_sent', name: 'What went out', status: 'live', what: 'Every message.', where: 'Tables below', live: [{ label: 'rows', value: '120' }] }] },
];

describe('PillarsView', () => {
  it('shows the four questions, starts on what TARA can see, and each part carries its live numbers and an honest status', () => {
    render(<PillarsView pillars={PILLARS} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('What TARA can see'), expect.stringContaining('What TARA may do'), expect.stringContaining('What stops a wrong action'), expect.stringContaining('What TARA remembers')]));
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    const daily = within(screen.getByTestId('pillar-item-daily'));
    expect(daily.getByText('63,706')).toBeInTheDocument();
    expect(daily.getByText('2026-10-25')).toBeInTheDocument();
    expect(daily.getByText('Live')).toBeInTheDocument();
    expect(within(screen.getByTestId('pillar-item-blind')).getByText('Not yet')).toBeInTheDocument();
    expect(screen.getByTestId('pillar-tab-see').textContent).toContain('1 live · 1 not yet');
  });

  it('opens another question on a click and shows its parts instead', async () => {
    render(<PillarsView pillars={PILLARS} />);
    await userEvent.click(screen.getByTestId('pillar-tab-stops'));
    expect(screen.getByTestId('pillar-tab-stops').getAttribute('aria-selected')).toBe('true');
    expect(within(screen.getByTestId('pillar-item-review')).getByText('Partly')).toBeInTheDocument();
    expect(screen.queryByTestId('pillar-item-daily')).toBeNull();
    await userEvent.click(screen.getByTestId('pillar-tab-may'));
    expect(within(screen.getByTestId('pillar-item-frequency')).getByText('3 / 7 days')).toBeInTheDocument();
  });
});
