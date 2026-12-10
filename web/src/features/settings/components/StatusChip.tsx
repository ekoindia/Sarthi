import React from 'react';
import type { ProviderId, ProviderStatus } from '../types';

/** configured (green) / needs key (amber) / CLI not logged in (red) — docs/architecture/llm-provider-architecture.md §6.2. */
function chipTone(status: ProviderStatus): 'ok' | 'warn' | 'error' {
  if (status.configured) return 'ok';
  if (status.id === 'claude_cli') return 'error';
  return 'warn';
}

export function StatusChip({ status }: { status: ProviderStatus }) {
  const tone = chipTone(status);
  const label = status.configured ? 'Configured' : status.id === 'claude_cli' ? 'CLI not logged in' : 'Needs key';
  return (
    <span
      className={`eko-settings-chip eko-settings-chip--${tone}`}
      data-testid={`settings-status-${status.id as ProviderId}`}
      title={status.detail}
    >
      {label}
    </span>
  );
}
