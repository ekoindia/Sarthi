import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { HierarchyPage } from './HierarchyPage';
import { FeedAgentPage } from '../dashboard/FeedAgentPage';
import { GrowthPage } from '../dashboard/GrowthPage';
import { CspJourneyPage } from '../dashboard/CspJourneyPage';
import './hierarchy.css';

export type HubTab = 'feed' | 'map' | 'growth' | 'journey';

const TABS: Array<{ key: HubTab; label: string; hint: string }> = [
  { key: 'feed', label: 'Feed an agent', hint: 'Give a message or information to any part and see how it reaches every CSP' },
  { key: 'map', label: 'Hierarchy map', hint: 'Every circle, RBO, branch, AO, RM and DC, each with its own agent' },
  { key: 'growth', label: 'Growing or slipping', hint: 'Which partners are growing and which are slipping, scored every day' },
  { key: 'journey', label: "One partner's journey", hint: 'Everything that happened with a single partner, in order' },
];

const isTab = (v: string | null): v is HubTab => TABS.some((t) => t.key === v);

/**
 * One home for everything about the hierarchy: feeding an agent first, then the map of every part and its agent, who is growing or slipping, and one partner's
 * journey. Each used to be its own card on the Partners page; they are the same work seen from different sides, so they sit under one name and one tab strip.
 */
export function HierarchyHub() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: HubTab = isTab(asked) ? asked : 'feed';
  const pick = (key: HubTab) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', key); return n; }, { replace: true });
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    pick(TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].key);
  };
  return (
    <div className="hh" data-testid="hierarchy-hub">
      <div className="hh-head">
        <h1>Hierarchy</h1>
        <p>Feed any part of the hierarchy, see every part and its agent, and see who is growing, slipping or what happened to one partner, all in one place.</p>
      </div>
      <div className="hh-tabs" role="tablist" aria-label="Hierarchy">
        {TABS.map((t, i) => (
          <button key={t.key} type="button" role="tab" id={`hh-tab-${t.key}`} aria-selected={tab === t.key} aria-controls="hh-panel" tabIndex={tab === t.key ? 0 : -1} title={t.hint}
            className={`hh-tab${tab === t.key ? ' on' : ''}`} onClick={() => pick(t.key)} onKeyDown={(e) => onKey(e, i)} data-testid={`hub-tab-${t.key}`}>{t.label}</button>
        ))}
      </div>
      <div id="hh-panel" role="tabpanel" aria-labelledby={`hh-tab-${tab}`} data-testid={`hub-panel-${tab}`}>
        {tab === 'feed' && <FeedAgentPage />}
        {tab === 'map' && <HierarchyPage />}
        {tab === 'growth' && <GrowthPage />}
        {tab === 'journey' && <CspJourneyPage />}
      </div>
    </div>
  );
}

export default HierarchyHub;
