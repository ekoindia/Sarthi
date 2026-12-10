import React, { useState } from 'react';
import { Navigate } from 'react-router-dom';
import './settings.css';
import './team.css';
import { SessionProvider, useSession } from './session/SessionContext';
import { SettingsCard } from './components/SettingsCard';
import { TeamPage } from './components/TeamPage';
import { DataSourcesPage } from './components/DataSourcesPage';
import { MessageTemplatesPage } from './components/MessageTemplatesPage';
import { BusinessSettingsPage } from './components/BusinessSettingsPage';
import { SampleDataPage } from './components/SampleDataPage';
import { LeadersPage } from './components/LeadersPage';
import { OnboardingWizard } from '../onboarding/OnboardingWizard';
import { SheetSyncsPage } from '../sheetSyncs/SheetSyncsPage';
import type { Session } from './types';

export interface SettingsAppProps {
  viewer?: Partial<Session>;
}

/**
 * Top-level entry point for Settings — role-aware per docs/team-management-prd.md §2.2:
 * operator -> LLM Provider (unchanged), business_admin -> Team (new), standard_user ->
 * no section it owns, so nothing renders here (the host shell also never links here for
 * that role — this is defense-in-depth against a direct `/settings` visit, §4 rule 4).
 */
export function SettingsApp({ viewer }: SettingsAppProps) {
  return (
    <SessionProvider value={viewer}>
      <SettingsGate />
    </SessionProvider>
  );
}

function SettingsGate() {
  const session = useSession();

  if (session.role === 'operator') {
    return <OperatorSettings />;
  }

  if (session.role === 'business_admin') {
    return <BusinessAdminSettings />;
  }

  // standard_user (or an unrecognized role): owns no Settings section — never a
  // shown-but-empty or shown-but-403 tab (docs/team-management-prd.md §2.2).
  return <Navigate to="/dashboard" replace />;
}

type OperatorTab = 'llm-provider' | 'leaders' | 'business' | 'add-business' | 'sample' | 'sheet-sync';

/**
 * Operator's Settings sub-sections: LLM Provider (platform-wide, unchanged)
 * and Sheet Sync (per-Business — the operator picks which Business inside
 * the page itself, same as under Entities). Sheet Sync used to be reachable
 * only from the Entities tab; it's added here too per explicit user request,
 * so it shows up wherever someone looks for "settings".
 */
function OperatorSettings() {
  const [tab, setTab] = useState<OperatorTab>('llm-provider');

  const TABS: Array<{ key: OperatorTab; label: string }> = [
    { key: 'llm-provider', label: 'LLM Provider' },
    { key: 'leaders', label: 'Leader logins' },
    { key: 'business', label: 'Goal and names' },
    { key: 'add-business', label: 'Add a business' },
    { key: 'sample', label: 'Sample data' },
    { key: 'sheet-sync', label: 'Sheet Sync' },
  ];

  return (
    <div className="efd-root efd-vnav-layout">
      <div className="efd-vnav" role="tablist" aria-label="Settings">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`efd-vnav-item ${tab === t.key ? 'efd-on' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="efd-vnav-content">
        {tab === 'llm-provider' && (
          <div className="eko-settings">
            <SettingsCard />
          </div>
        )}
        {tab === 'leaders' && <LeadersPage />}
        {tab === 'business' && <BusinessSettingsPage />}
        {tab === 'add-business' && <OnboardingWizard />}
        {tab === 'sample' && <SampleDataPage />}
        {tab === 'sheet-sync' && <SheetSyncsPage />}
      </div>
    </div>
  );
}

type AdminTab = 'team' | 'business' | 'message-templates' | 'data-sources' | 'sheet-sync';

/** business_admin's Settings sub-sections: Team, Message Templates, Data Sources and Sheet Sync. */
function BusinessAdminSettings() {
  const [tab, setTab] = useState<AdminTab>('team');

  const TABS: Array<{ key: AdminTab; label: string }> = [
    { key: 'team', label: 'Team' },
    { key: 'business', label: 'Goal and names' },
    { key: 'message-templates', label: 'Message Templates' },
    { key: 'data-sources', label: 'Data Sources' },
    { key: 'sheet-sync', label: 'Sheet Sync' },
  ];

  return (
    <div className="efd-root efd-vnav-layout" data-testid="settings-team">
      <div className="efd-vnav" role="tablist" aria-label="Settings">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`efd-vnav-item ${tab === t.key ? 'efd-on' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="efd-vnav-content">
        {tab === 'team' && <TeamPage />}
        {tab === 'business' && <BusinessSettingsPage />}
        {tab === 'message-templates' && <MessageTemplatesPage />}
        {tab === 'data-sources' && <DataSourcesPage />}
        {tab === 'sheet-sync' && <SheetSyncsPage />}
      </div>
    </div>
  );
}
