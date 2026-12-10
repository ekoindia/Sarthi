import React from 'react';
import { AppRail, type AppRailProps } from './AppRail';
import './shell.css';

export interface AppFrameProps extends AppRailProps {
  /** The routed screen content (dashboard / entities / plans inbox / settings). */
  children: React.ReactNode;
}

/**
 * The authenticated app frame (docs/product/changes/DESIGN-CHANGE.md §6.2): a CSS grid of the
 * global rail + a content column. This is the chrome every signed-in screen
 * lives inside, so the Eko logo pinned in the rail is present "top-left of every
 * screen for all logins" (ask #3). The rail is fixed/sticky; only `.content`
 * scrolls. Drop-in for the old `.app-shell` two-column layout — the assembly
 * step mounts its route table as `children`.
 */
export function AppFrame({ children, ...rail }: AppFrameProps) {
  return (
    <div className="app-frame" data-testid="app-shell">
      <AppRail {...rail} />
      <div className="content" data-testid="app-content">
        {children}
      </div>
    </div>
  );
}
