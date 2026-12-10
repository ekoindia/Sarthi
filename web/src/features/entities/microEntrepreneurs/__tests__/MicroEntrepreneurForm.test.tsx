import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MicroEntrepreneurForm } from '../MicroEntrepreneurForm';

// functional-spec.md §2.5 AC2 — Creating a Micro-entrepreneur with
// sms_consent=true and no valid phone number is rejected with a clear
// validation error, both in manual form and bulk upload (this covers the
// manual-form half; bulk upload validation is a server-side concern).

// The form's <label> elements are not programmatically associated with their
// inputs (no htmlFor/id), so accessible-name queries don't resolve — walk the
// DOM structure (label's sibling input; switch's preceding-sibling button)
// the same way a sighted user reads the form, instead of weakening the
// component just to make selectors convenient.
function inputForLabel(labelText: string | RegExp): HTMLElement {
  const label = screen.getByText(labelText, { selector: 'label' });
  const input = label.parentElement!.querySelector('input, textarea, select');
  if (!input) throw new Error(`No input found for label "${labelText}"`);
  return input as HTMLElement;
}
function switchForLabel(labelText: string | RegExp): HTMLElement {
  const span = screen.getByText(labelText, { selector: 'span' });
  return span.previousElementSibling as HTMLElement;
}

describe('MicroEntrepreneurForm — consent/contact validation (functional-spec §2.5 AC2)', () => {
  it('rejects submit when SMS consent is on but no phone number is provided', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<MicroEntrepreneurForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Micro-entrepreneur Code/), 'ME001');
    await user.type(inputForLabel(/Full Name/), 'Asha Devi');
    await user.click(switchForLabel('SMS consent'));

    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(/valid E\.164 phone number is required/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('rejects submit when SMS consent is on with a malformed phone number', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<MicroEntrepreneurForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Micro-entrepreneur Code/), 'ME001');
    await user.type(inputForLabel(/Full Name/), 'Asha Devi');
    await user.click(switchForLabel('SMS consent'));
    await user.type(screen.getByPlaceholderText('+91…'), '98123');

    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(/valid E\.164 phone number is required/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('accepts submit once a valid E.164 phone number is supplied alongside SMS consent', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(<MicroEntrepreneurForm businessName="Eko Trading" onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(inputForLabel(/Micro-entrepreneur Code/), 'ME001');
    await user.type(inputForLabel(/Full Name/), 'Asha Devi');
    await user.click(switchForLabel('SMS consent'));
    await user.type(screen.getByPlaceholderText('+91…'), '+919812345678');

    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ phone_e164: '+919812345678', sms_opt_in: true }));
  });
});
