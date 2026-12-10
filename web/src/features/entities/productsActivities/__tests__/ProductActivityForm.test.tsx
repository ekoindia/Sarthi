import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProductActivityForm } from '../ProductActivityForm';

// functional-spec.md §3.5 AC1 — Creating a Product without `unit_of_sale` is
// rejected; creating an Activity without it succeeds.

function inputForLabel(labelText: string | RegExp): HTMLElement {
  const label = screen.getByText(labelText, { selector: 'label' });
  const input = label.parentElement!.querySelector('input, textarea, select');
  if (!input) throw new Error(`No input found for label "${labelText}"`);
  return input as HTMLElement;
}

describe('ProductActivityForm — unit_of_sale requirement by kind (functional-spec §3.5 AC1)', () => {
  it('rejects creating a Product with no Unit of Sale', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<ProductActivityForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);
    // 'product' is the default selected kind — no need to click it.

    await user.type(inputForLabel(/^Code/), 'AEPS');
    await user.type(inputForLabel(/^Name/), 'AePS Cash-out');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(/Unit of Sale is required for a Product/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('succeeds creating an Activity with no Unit of Sale', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<ProductActivityForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Activity \(non-sales\)/i }));

    await user.type(inputForLabel(/^Code/), 'KYCDOC');
    await user.type(inputForLabel(/^Name/), 'KYC document submission');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'activity' }));
  });

  it('succeeds creating a Product once Unit of Sale is supplied', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<ProductActivityForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/^Code/), 'AEPS');
    await user.type(inputForLabel(/^Name/), 'AePS Cash-out');
    await user.type(screen.getByPlaceholderText('₹ / policy / unit'), '₹');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'product', unit_of_sale: '₹' }));
  });
});
