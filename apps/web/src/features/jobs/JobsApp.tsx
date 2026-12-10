import React from 'react';
import { JobsPage } from './JobsPage';

/**
 * Self-contained entry point for the Jobs/Playbooks feature — one automation
 * rule per Job (data source + conditions + recipients/channels + schedule).
 * Mount `<JobsApp />` wrapped in the Entities `<SessionProvider>` (same as
 * `/entities`) so it can reuse `useBusinessScope` unchanged.
 */
export function JobsApp() {
  return (
    <div className="efd-root">
      <JobsPage />
    </div>
  );
}
