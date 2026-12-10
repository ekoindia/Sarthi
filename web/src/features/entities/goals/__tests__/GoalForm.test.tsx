import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GoalForm } from '../GoalForm';
import * as meApi from '../../api/microEntrepreneurs';
import * as paApi from '../../api/productsActivities';

// functional-spec.md §4.7 — Goal measurability/validation acceptance criteria.
// AC1 covers the growth_pct baseline requiring a resolvable prior period; the
// client-side half of that contract is that Growth-% mode always requires an
// explicit, positive growth_pct value before submit is allowed. AC re target
// (§4.4 field table: Target must be > 0) is also exercised here since it's
// part of the same "five measurable dimensions" contract (§4.7 AC6).

vi.mock('../../api/microEntrepreneurs', () => ({ listMicroEntrepreneurs: vi.fn() }));
vi.mock('../../api/productsActivities', () => ({ listProductsActivities: vi.fn() }));

function inputForLabel(labelText: string | RegExp): HTMLElement {
  const label = screen.getByText(labelText, { selector: 'label' });
  const input = label.parentElement!.querySelector('input, textarea, select');
  if (!input) throw new Error(`No input found for label "${labelText}"`);
  return input as HTMLElement;
}

beforeEach(() => {
  vi.mocked(meApi.listMicroEntrepreneurs).mockResolvedValue({
    data: [{ id: 'me-1', full_name: 'Asha Devi', external_ref: 'ME001' }],
    page: { total_count: 1 },
  } as any);
  vi.mocked(paApi.listProductsActivities).mockResolvedValue({
    data: [{ id: 'pa-1', name: 'AePS Cash-out' }],
    page: { total_count: 1 },
  } as any);
});

describe('GoalForm — measurable-dimension validation (functional-spec §4.7)', () => {
  it('AC1 (client half): a Monthly goal in Growth-% baseline mode requires an explicit positive growth_pct before submit', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<GoalForm businessId="biz-1" businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Goal Title/), '10% growth — Aug 2026');
    await user.selectOptions(inputForLabel(/Micro-entrepreneur/), 'me-1');
    await user.selectOptions(inputForLabel(/Product \/ Activity/), 'pa-1');
    // Goal Type defaults to Monthly (recurring); Baseline Mode defaults to Absolute.
    await user.selectOptions(inputForLabel(/Baseline Mode/), 'growth_pct');

    await user.click(screen.getByRole('button', { name: 'Create Goal' }));

    expect(await screen.findByText(/Growth % is required and must be > 0/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('rejects a target of 0 (Target must be > 0, per §4.4 field table)', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<GoalForm businessId="biz-1" businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Goal Title/), 'Zero target goal');
    await user.selectOptions(inputForLabel(/Micro-entrepreneur/), 'me-1');
    await user.selectOptions(inputForLabel(/Product \/ Activity/), 'pa-1');
    const target = inputForLabel(/^Target$/) as HTMLInputElement;
    await user.clear(target);
    await user.type(target, '0');

    await user.click(screen.getByRole('button', { name: 'Create Goal' }));

    expect(await screen.findByText(/Target must be greater than 0/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('requires a Deadline for a One-time goal', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<GoalForm businessId="biz-1" businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Goal Title/), 'One-time KYC push');
    await user.selectOptions(inputForLabel(/Micro-entrepreneur/), 'me-1');
    await user.selectOptions(inputForLabel(/Product \/ Activity/), 'pa-1');
    await user.click(screen.getByRole('button', { name: 'One-time' }));
    const target = inputForLabel(/^Target$/) as HTMLInputElement;
    await user.clear(target);
    await user.type(target, '2');

    await user.click(screen.getByRole('button', { name: 'Create Goal' }));

    expect(await screen.findByText(/Deadline is required for a One-time goal/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
