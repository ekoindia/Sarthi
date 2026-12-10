import React, { useState } from 'react';
import './design-tokens.css';
import { BusinessesPage } from './businesses/BusinessesPage';
import { MicroEntrepreneursPage } from './microEntrepreneurs/MicroEntrepreneursPage';
import { ProductsActivitiesPage } from './productsActivities/ProductsActivitiesPage';
import { GoalsPage } from './goals/GoalsPage';
import { AchievementsPage } from './achievements/AchievementsPage';
import { EntitiesOverview, type EntitySection } from './EntitiesOverview';
import { BusinessScopeProvider } from './components/BusinessScopeContext';

type EntityTab = 'overview' | EntitySection;

const TABS: Array<{ key: EntitySection; label: string }> = [
  // 'businesses' is deliberately NOT in this nav list — per explicit user
  // request 2026-09-09, having it as its own item duplicated the "⌂
  // Entities" overview, which already IS the real Businesses picker (Step
  // 1). The Businesses CRUD table (create/edit/deactivate) is still fully
  // reachable, just from the overview's "Manage Businesses" button — same
  // `tab === 'businesses'` render below, one fewer nav entry pointing at it.
  { key: 'micro-entrepreneurs', label: 'Partners' },
  { key: 'products', label: 'Products' },
  { key: 'activities', label: 'Activities' },
  { key: 'goals', label: 'Targets' },
  { key: 'achievements', label: 'Achievements' },
  // Sheet Sync lived here briefly (2026-09-07 — moved off its own top-level
  // rail icon since every real Sheet Sync belongs to one specific Business).
  // Removed 2026-09-09 per explicit user request once it was ALSO added to
  // Settings (operator's and business_admin's own "Sheet Sync" tab) — having
  // it in both places was redundant. Settings is now its one home; the
  // underlying /sheet-syncs route and SheetSyncsPage component are unchanged.
];

/**
 * Self-contained entry point for the whole Entity-management surface
 * (PRD §4 — Businesses / Micro-entrepreneurs / Products-Activities / Goals /
 * Achievements). Mount `<EntitiesApp />` at whatever route the app shell
 * assigns to entity management; it manages its own sub-navigation so it
 * works whether or not the shell uses a router. For a router-based shell,
 * the five page components below are also exported individually.
 *
 * Lands on `EntitiesOverview` (a card per section with a live count) rather
 * than dropping straight into the Businesses table — per explicit user
 * request 2026-09-09, "when I come I normally can see things ... production
 * level thing". Clicking a card, or a nav item once inside a section, both
 * just set `tab`; "⌂ Entities" at the top of the nav returns to the overview.
 *
 * The section list is a vertical sidebar (`.efd-vnav-*`, shared with
 * Settings), not a horizontal tab strip — per explicit user request
 * 2026-09-09, "if I select it vertically the tab should open", matching the
 * pattern already built for Settings.
 */
export function EntitiesApp({ initialTab = 'overview' }: { initialTab?: EntityTab }) {
  return (
    <BusinessScopeProvider>
      <EntitiesInner initialTab={initialTab} />
    </BusinessScopeProvider>
  );
}

function EntitiesInner({ initialTab }: { initialTab: EntityTab }) {
  const [tab, setTab] = useState<EntityTab>(initialTab);
  const heading = tab === 'businesses' ? 'Manage businesses' : TABS.find((x) => x.key === tab)?.label ?? '';

  // No side menu: pick a business, pick a section card, and that section opens on its own with a way back.
  return (
    <div className="efd-root efd-ent">
      {tab !== 'overview' && (
        <div className="efd-ent-bar">
          <button type="button" className="efd-ent-back" onClick={() => setTab('overview')}>
            ← {tab === 'businesses' ? 'Businesses' : 'Back to sections'}
          </button>
          <span className="efd-ent-title">{heading}</span>
        </div>
      )}
      <div className="efd-ent-body">
        {tab === 'overview' && <EntitiesOverview onSelect={setTab} onManageBusinesses={() => setTab('businesses')} />}
        {tab === 'businesses' && <BusinessesPage />}
        {tab === 'micro-entrepreneurs' && <MicroEntrepreneursPage />}
        {tab === 'products' && <ProductsActivitiesPage fixedKind="product" />}
        {tab === 'activities' && <ProductsActivitiesPage fixedKind="activity" />}
        {tab === 'goals' && <GoalsPage />}
        {tab === 'achievements' && <AchievementsPage />}
      </div>
    </div>
  );
}
