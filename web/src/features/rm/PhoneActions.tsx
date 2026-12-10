import React from 'react';

/** wa.me wants country code + number, digits only. 10-digit Indian numbers get 91; anything that cannot be a phone number gives null. */
export function whatsappUrl(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `https://wa.me/91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `https://wa.me/${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `https://wa.me/91${digits.slice(1)}`;
  return null;
}

/** The two things an RM does with a number: call it, or message it on WhatsApp. Big enough to tap on a phone. */
export function PhoneActions({ phone }: { phone: string | null | undefined }) {
  if (!phone) return null;
  const wa = whatsappUrl(phone);
  return (
    <span className="rm-phone-actions">
      <a className="rm-call-phone" href={`tel:${phone}`}>📞 {phone}</a>
      {wa && <a className="rm-wa" href={wa} target="_blank" rel="noopener noreferrer" aria-label={`Message ${phone} on WhatsApp`}>💬 WhatsApp</a>}
    </span>
  );
}
