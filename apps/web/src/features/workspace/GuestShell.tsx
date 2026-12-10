import React from 'react';
import { WorkspacePage } from './WorkspacePage';
import './workspace.css';

/**
 * What a guest sees: a slim header and their Workspace conversation — nothing else of TARA. A guest is someone invited by email who
 * has no TARA login; the server only lets them reach the Workspace (guestGate.js), this just does not offer anything else.
 */
export function GuestShell({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  return (
    <div className="ws-guest" data-testid="guest-shell">
      <header className="ws-guest-bar">
        <b className="ws-guest-brand">TARA</b>
        <span className="ws-guest-tag">Workspace · invited guest</span>
        <span className="ws-guest-spacer" />
        <span className="ws-guest-email" title={email}>{email}</span>
        <button type="button" className="ws-btn" onClick={onSignOut}>Sign out</button>
      </header>
      <WorkspacePage guest />
    </div>
  );
}
