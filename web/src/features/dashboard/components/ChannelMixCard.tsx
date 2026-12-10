import React from 'react';
import type { ChannelMix } from '../types';

const CHANNEL_ORDER: Array<{ key: keyof ChannelMix; label: string; color: string }> = [
  { key: 'whatsapp', label: 'WhatsApp', color: 'var(--efd-verified-fg)' },
  { key: 'sms', label: 'SMS', color: 'var(--efd-running-fg)' },
  { key: 'email', label: 'Email', color: 'var(--efd-gold)' },
  { key: 'call', label: 'Call', color: 'var(--efd-failed-fg)' },
];

/**
 * Today's channel mix, Call visually distinguished per functional-spec §7.1
 * ("Call share highlighted given its flagged risk").
 */
export function ChannelMixCard({ mix }: { mix: ChannelMix }) {
  const total = mix.sms + mix.whatsapp + mix.email + mix.call || 1;

  return (
    <div className="efd-hbars">
      {CHANNEL_ORDER.map(({ key, label, color }) => {
        const value = mix[key];
        const pct = Math.round((value / total) * 100);
        return (
          <div className="efd-hbar" key={key}>
            <div className="efd-top">
              <span>
                {label}
                {key === 'call' && value > 0 && <span className="efd-flag">HIGH-COST</span>}
              </span>
              <span className="efd-n">
                {value} · {pct}%
              </span>
            </div>
            <div className="efd-bar">
              <i style={{ width: `${pct}%`, background: color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
