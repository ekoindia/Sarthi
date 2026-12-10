import React from 'react';
import { SheetSyncsPage } from './SheetSyncsPage';

/**
 * Self-contained entry point for the Sheet Sync feature. Mount
 * `<SheetSyncsApp />` wrapped in the Entities `<SessionProvider>` (same as
 * `/entities` and `/jobs`) so it can reuse `useBusinessScope` unchanged.
 */
export function SheetSyncsApp() {
  return (
    <div className="efd-root">
      <SheetSyncsPage />
    </div>
  );
}
