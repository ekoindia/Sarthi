import React, { useEffect, useState } from 'react';
import { useSession } from './session/SessionContext';
import { useBusinesses } from './hooks/useBusinesses';
import { useSharedBusinessScope } from './components/BusinessScopeContext';
import { listMicroEntrepreneurs } from './api/microEntrepreneurs';
import { listProductsActivities } from './api/productsActivities';
import { listGoals } from './api/goals';
import { listAchievements } from './api/achievements';
import type { Business } from './types';
import { Link, useInRouterContext } from 'react-router-dom';
import ekoKioskLogo from '../../shell/eko-kiosk-logo.svg';

/** The businesses that have their own logo. SBI Kiosk runs on the Eko Kiosk brand; any other business gets its initials. */
const logoFor = (name: string | null | undefined, ref?: string | null): string | null => (/sbi[\s-]*kiosk/i.test(`${name ?? ''} ${ref ?? ''}`) ? ekoKioskLogo : null);

export type EntitySection =
  | 'businesses'
  | 'micro-entrepreneurs'
  | 'products'
  | 'activities'
  | 'goals'
  | 'achievements';

interface CardDef {
  icon: string;
  key: EntitySection;
  label: string;
  description: string;
  tone: string;
}

const CARDS: CardDef[] = [
  { icon: '👥', key: 'micro-entrepreneurs', label: 'Partners', description: 'Every real CSP/partner on the ground.', tone: 'running' },
  { icon: '📦', key: 'products', label: 'Products', description: 'Schemes and financial products offered.', tone: 'verified' },
  { icon: '✅', key: 'activities', label: 'Activities', description: 'Non-product activities tracked toward a Goal.', tone: 'verified' },
  { icon: '🎯', key: 'goals', label: 'Targets', description: 'Every active and past Goal.', tone: 'parked' },
  { icon: '📈', key: 'achievements', label: 'Achievements', description: 'Day-by-day progress readings for every Goal.', tone: 'parked' },
];

/** The other things that belong to a business: each opens its own page. */
const TOOLS: Array<{ icon: string; label: string; description: string; to: string }> = [
  { icon: '🏛️', label: 'Hierarchy', description: 'Feed any part of the hierarchy, see every circle, RBO, branch, AO, RM and DC with its agent, who is growing or slipping, and one partner’s journey. All in one place.', to: '/hierarchy' },
  { icon: '📣', label: 'Scheme messages', description: 'The scheme and focus messages the agent sends to partners.', to: '/sara-digest' },
  { icon: '🔄', label: 'Sheet syncs', description: 'The Google Sheets that feed this business, and when they last ran.', to: '/sheet-syncs' },
];

const STATUS_TONE: Record<string, string> = { active: 'verified', suspended: 'parked', archived: 'failed' };

/**
 * Two-step landing page for /entities, per explicit user request 2026-09-09:
 * "I want that we should see there Businesses and when I click on that then
 * we should land on this thing as per that" — Step 1 shows the real
 * Businesses as clickable cards (not a small dropdown); clicking one lands
 * on Step 2, the per-section overview (a card per section with a live
 * count) scoped to that Business. A business_admin only ever has the one
 * Business anyway, so they skip straight to Step 2.
 */
export function EntitiesOverview({ onSelect, onManageBusinesses }: { onSelect: (section: EntitySection) => void; onManageBusinesses: () => void }) {
  const session = useSession();
  const { businesses, loading } = useBusinesses();
  const shared = useSharedBusinessScope();
  const locked = session.role === 'business_admin';
  // Remember which business is open, so "Back" from a section (or the browser's Back from a report) returns to ITS cards,
  // not to the list of businesses.
  const remembered = (): string | null => {
    if (shared?.selected) return shared.selected;
    try { return sessionStorage.getItem('tara.partners.business'); } catch { return null; }
  };
  const [pickedId, setPickedId] = useState<string | null>(remembered);
  useEffect(() => { if (pickedId && shared && shared.selected !== pickedId) shared.setSelected(pickedId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // Writes the pick into BusinessScopeContext too (when EntitiesApp has
  // mounted a BusinessScopeProvider around this tree) — every section page
  // reads the SAME shared selection via useBusinessScope(), so opening a
  // section (by card or by tab) after picking a Business here shows that
  // Business's data, not whichever one happened to load first. Fixes a real
  // reported bug: picking a non-default Business, then opening a section,
  // silently showed the wrong Business's data because each page tracked its
  // own separate, unsynced selection.
  const pickBusiness = (id: string) => {
    setPickedId(id);
    shared?.setSelected(id);
    try { sessionStorage.setItem('tara.partners.business', id); } catch { /* not remembering is fine */ }
  };

  const effectiveBusinessId = locked ? session.businessId ?? null : pickedId;
  const effectiveBusiness = businesses.find((b) => b.id === effectiveBusinessId) ?? null;
  // Only real, currently-active Businesses belong on this picker — a
  // suspended/archived one isn't something to open and work in day-to-day.
  const activeBusinesses = businesses.filter((b) => b.status === 'active');

  if (!effectiveBusinessId) {
    return (
      <div>
        <div className="efd-sec-intro">
          <div style={{ flex: 1, minWidth: 260 }}>
            <div className="efd-eyebrow">Partners and goals</div>
            <div className="efd-h2">Your businesses</div>
            <p>Pick a Business to see everything real for it.</p>
          </div>
          <button type="button" className="efd-btn" onClick={onManageBusinesses}>
            Manage Businesses
          </button>
        </div>

        {loading && <div className="efd-hint">Loading…</div>}

        {!loading && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: 'var(--efd-s4)',
            }}
          >
            {activeBusinesses.map((b) => (
              <BusinessCard key={b.id} business={b} onClick={() => pickBusiness(b.id)} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <SectionCards
      businessId={effectiveBusinessId}
      businessName={effectiveBusiness?.name}
      onSelect={onSelect}
      onBack={locked ? undefined : () => { setPickedId(null); shared?.setSelected(''); try { sessionStorage.removeItem('tara.partners.business'); } catch { /* fine */ } }}
    />
  );
}

const CHANNEL_WORDS: Record<string, string> = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email', call: 'Calls' };

function BusinessCard({ business, onClick }: { business: Business; onClick: () => void }) {
  const initials = business.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
  return (
    <button type="button" onClick={onClick} className="efd-biz-card" aria-label={`Open ${business.name}`}>
      <span className="efd-biz-top">
        <span className={logoFor(business.name, business.external_ref) ? 'efd-biz-ico efd-biz-logo' : 'efd-biz-ico'} aria-hidden="true">{logoFor(business.name, business.external_ref) ? <img src={logoFor(business.name, business.external_ref) as string} alt="" /> : initials}</span>
        <span className={`efd-biz-status ${business.status}`}>{business.status === 'active' ? 'Active' : business.status}</span>
      </span>
      <span className="efd-biz-name">{business.name}</span>
      <span className="efd-biz-ref efd-mono">{business.external_ref}</span>
      <span className="efd-biz-tags">
        {business.default_channels_allowed.map((c) => (
          <span key={c} className="efd-tag">{CHANNEL_WORDS[c] ?? c}</span>
        ))}
      </span>
      <span className="efd-biz-go" aria-hidden="true">Open →</span>
    </button>
  );
}

function SectionCards({
  businessId,
  businessName,
  onSelect,
  onBack,
}: {
  businessId: string;
  businessName?: string;
  onSelect: (section: EntitySection) => void;
  onBack?: () => void;
}) {
  const inRouter = useInRouterContext();
  const [counts, setCounts] = useState<Partial<Record<EntitySection, number | null>>>({});

  useEffect(() => {
    let cancelled = false;
    setCounts({});
    const filters = { business_id: businessId, limit: 1 };

    const jobs: Array<[EntitySection, Promise<{ page: { total_count: number } }>]> = [
      ['micro-entrepreneurs', listMicroEntrepreneurs(filters)],
      ['products', listProductsActivities({ ...filters, kind: 'product' })],
      ['activities', listProductsActivities({ ...filters, kind: 'activity' })],
      ['goals', listGoals(filters)],
      ['achievements', listAchievements(filters)],
    ];

    for (const [key, promise] of jobs) {
      promise
        .then((res) => {
          if (!cancelled) setCounts((prev) => ({ ...prev, [key]: res.page.total_count }));
        })
        .catch(() => {
          if (!cancelled) setCounts((prev) => ({ ...prev, [key]: null }));
        });
    }

    return () => {
      cancelled = true;
    };
  }, [businessId]);

  return (
    <div>
      <div className="efd-sec-intro">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="efd-eyebrow">Partners and goals</div>
          <div className="efd-h2 efd-h2-logo">{logoFor(businessName) && <img src={logoFor(businessName) as string} alt="" className="efd-h2-img" />}{businessName ?? 'Your business'}</div>
          <p>Pick a section to open it. Use “Back to sections” to choose another one.</p>
        </div>
        {onBack && (
          <button type="button" className="efd-btn efd-ghost" onClick={onBack}>
            ← Businesses
          </button>
        )}
      </div>

      <div className="efd-sec-grid">
        {CARDS.map((c) => {
          const count = counts[c.key];
          return (
            <button key={c.key} type="button" onClick={() => onSelect(c.key)} className="efd-sec-card" aria-label={`Open ${c.label}`}>
              <span className="efd-sec-top">
                <span className="efd-sec-ico" aria-hidden="true">{c.icon}</span>
                <span className="efd-sec-label">{c.label}</span>
              </span>
              <span className="efd-sec-count">{count === undefined ? '…' : count === null ? '—' : count.toLocaleString('en-IN')}</span>
              <span className="efd-sec-desc">{c.description}</span>
              <span className="efd-sec-go" aria-hidden="true">Open →</span>
            </button>
          );
        })}
      </div>

      <h3 className="efd-sec-sub">Reports and tools for {businessName ?? 'this business'}</h3>
      <div className="efd-sec-grid">
        {TOOLS.map((tool) => {
          const body = (
            <>
              <span className="efd-sec-top">
                <span className="efd-sec-ico" aria-hidden="true">{tool.icon}</span>
                <span className="efd-sec-label">{tool.label}</span>
              </span>
              <span className="efd-sec-desc">{tool.description}</span>
              <span className="efd-sec-go" aria-hidden="true">Open →</span>
            </>
          );
          return inRouter ? (
            <Link key={tool.to} to={tool.to} className="efd-sec-card" aria-label={`Open ${tool.label}`}>{body}</Link>
          ) : (
            <a key={tool.to} href={tool.to} className="efd-sec-card" aria-label={`Open ${tool.label}`}>{body}</a>
          );
        })}
      </div>
    </div>
  );
}
