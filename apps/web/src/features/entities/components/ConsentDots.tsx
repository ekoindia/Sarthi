import React from 'react';

export interface ConsentFlags {
  sms_opt_in: boolean;
  whatsapp_opt_in: boolean;
  email_opt_in: boolean;
  call_opt_in: boolean;
}

const CHANNELS: Array<{ key: keyof ConsentFlags; label: string; name: string; call?: boolean }> = [
  { key: 'sms_opt_in', label: 'S', name: 'SMS' },
  { key: 'whatsapp_opt_in', label: 'W', name: 'WhatsApp' },
  { key: 'email_opt_in', label: 'E', name: 'Email' },
  { key: 'call_opt_in', label: 'C', name: 'Phone calls', call: true },
];

/** Compact per-channel consent indicator used on the Micro-entrepreneur list/detail. */
export function ConsentDots({ consent, words = false }: { consent: ConsentFlags; /** show the channel names (WhatsApp, Email…) instead of single letters */ words?: boolean }) {
  return (
    <span className={words ? 'efd-consent efd-consent-words' : 'efd-consent'} title="Which ways this partner has agreed to be contacted">
      {CHANNELS.map((c) => (
        <i
          key={c.key}
          className={`${c.call ? 'efd-call' : ''} ${consent[c.key] ? 'efd-on' : ''}`}
          title={`${c.name}: ${consent[c.key] ? 'allowed to contact' : 'not allowed to contact'}`}
        >
          {words ? c.name : c.label}
        </i>
      ))}
    </span>
  );
}
