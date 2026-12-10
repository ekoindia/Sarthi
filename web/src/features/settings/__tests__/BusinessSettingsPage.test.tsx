import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BusinessSettingsPage, inrFormat, inrWords } from '../components/BusinessSettingsPage';

let settings: { monthly_goal_inr: number; partner_label: string };
let puts: unknown[];
const ok = (d: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } }));
function respond(url: string, init?: RequestInit) {
  if (url.includes('/businesses')) return ok({ data: [{ id: 'b1', name: 'SBI Kiosk', status: 'active' }] });
  if (url.includes('/business-settings') && init?.method === 'PUT') {
    const body = JSON.parse(String(init.body));
    puts.push(body);
    if (body.settings.monthly_goal_inr < 100000) return ok({ error: { message: 'The monthly goal must be a whole number of rupees between ₹1 lakh and ₹1 lakh crore.' } }, 422);
    settings = body.settings;
    return ok({ settings });
  }
  if (url.includes('/business-settings')) return ok({ settings, fields: [] });
  return ok({ error: { message: `unexpected ${url}` } }, 404);
}
beforeEach(() => {
  settings = { monthly_goal_inr: 10000000, partner_label: 'CSP', cost_whatsapp_inr: 0, cost_email_inr: 0, cost_call_inr: 0, monthly_message_limit: 0 };
  puts = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => respond(String(url), init)));
});
afterEach(() => vi.unstubAllGlobals());

describe('BusinessSettingsPage', () => {
  it('shows the current goal in Indian format with words beside it, and Save is off until something changes', async () => {
    render(<BusinessSettingsPage />);
    const goal = (await screen.findByLabelText(/Monthly commission goal/)) as HTMLInputElement;
    await waitFor(() => expect(goal.value).toBe('1,00,00,000'));
    expect(screen.getByText('That is ₹1.00 crore a month.')).toBeTruthy();
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves a new goal and name as plain numbers, then confirms where it applies', async () => {
    render(<BusinessSettingsPage />);
    const goal = (await screen.findByLabelText(/Monthly commission goal/)) as HTMLInputElement;
    await waitFor(() => expect(goal.value).toBe('1,00,00,000'));
    fireEvent.change(goal, { target: { value: '2,00,00,000' } });
    fireEvent.change(screen.getByLabelText(/What you call one of your partners/), { target: { value: 'agent' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(puts).toEqual([{ businessId: 'b1', settings: { monthly_goal_inr: 20000000, partner_label: 'agent', cost_whatsapp_inr: 0, cost_email_inr: 0, cost_call_inr: 0, monthly_message_limit: 0 } }]));
    expect(await screen.findByText(/now apply across Today/)).toBeTruthy();
  });

  it('shows the server\'s reason when a value is refused', async () => {
    render(<BusinessSettingsPage />);
    const goal = (await screen.findByLabelText(/Monthly commission goal/)) as HTMLInputElement;
    await waitFor(() => expect(goal.value).toBe('1,00,00,000'));
    fireEvent.change(goal, { target: { value: '5000' } });
    fireEvent.click(screen.getByText('Save'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/between ₹1 lakh/);
  });

  it('formats rupees the Indian way', () => {
    expect(inrFormat(10000000)).toBe('1,00,00,000');
    expect(inrWords(2.5e7)).toBe('₹2.50 crore');
    expect(inrWords(8.5e6)).toBe('₹85.0 lakh');
  });
});
