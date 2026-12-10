import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PhoneActions, whatsappUrl } from '../PhoneActions';

describe('whatsappUrl', () => {
  it('turns an Indian number into a wa.me link, whatever way it was written', () => {
    expect(whatsappUrl('9876543210')).toBe('https://wa.me/919876543210');
    expect(whatsappUrl('+91 98765 43210')).toBe('https://wa.me/919876543210');
    expect(whatsappUrl('919876543210')).toBe('https://wa.me/919876543210');
    expect(whatsappUrl('09876543210')).toBe('https://wa.me/919876543210');
  });
  it('gives nothing for something that cannot be a phone number', () => {
    expect(whatsappUrl('12345')).toBeNull();
    expect(whatsappUrl('')).toBeNull();
    expect(whatsappUrl(null)).toBeNull();
  });
});

describe('PhoneActions', () => {
  it('shows a call link and a WhatsApp link', () => {
    render(<PhoneActions phone="+919876543210" />);
    expect(screen.getByText(/📞/).closest('a')?.getAttribute('href')).toBe('tel:+919876543210');
    const wa = screen.getByLabelText('Message +919876543210 on WhatsApp');
    expect(wa.getAttribute('href')).toBe('https://wa.me/919876543210');
    expect(wa.getAttribute('rel')).toContain('noopener');
  });
  it('shows nothing without a number, and only the call link for an odd number', () => {
    const { container, rerender } = render(<PhoneActions phone={null} />);
    expect(container.textContent).toBe('');
    rerender(<PhoneActions phone="12345" />);
    expect(screen.queryByText(/WhatsApp/)).toBeNull();
    expect(screen.getByText(/📞/)).toBeTruthy();
  });
});
