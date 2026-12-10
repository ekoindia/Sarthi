import React from 'react';

/**
 * The fail-loud banner (docs/architecture/llm-provider-architecture.md §6.2/§7) — shown whenever
 * the active provider selection is not currently usable. Same string the planning
 * surfaces show on a `provider_not_configured` response, so the message is consistent
 * end-to-end.
 */
export function FailLoudBanner() {
  return (
    <div className="eko-settings-banner" role="alert" data-testid="settings-failloud-banner">
      Connect an LLM provider in Settings
    </div>
  );
}
