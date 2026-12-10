import React from 'react';
import { NavLink } from 'react-router-dom';
import { allowed, type Who } from '../../app/sections';
import './agents.css';

export type AgentGroup = 'learning' | 'health';

const GROUPS: Record<AgentGroup, { label: string; items: Array<{ to: string; label: string; who: Who }> }> = {
  learning: { label: 'Learning', items: [{ to: '/insights', label: 'Insights', who: 'staff' }, { to: '/impact', label: 'Impact', who: 'staff' }] },
  health: { label: 'Health and rules', items: [{ to: '/watchdog', label: 'System health', who: 'all' }, { to: '/jobs', label: 'Automation rules', who: 'all' }, { to: '/activity', label: 'Activity log', who: 'staff' }] },
};

/** Pages that used to be separate tabs of Agents now share one tab; this is the small strip that moves between them (each keeps its own address, so old links still work). */
export function AgentGroupNav({ group, role }: { group: AgentGroup; role: string | undefined }) {
  const g = GROUPS[group];
  const items = g.items.filter((i) => allowed(i.who, role));
  if (items.length < 2) return null;
  return (
    <nav className="ag-sub-tabs" aria-label={g.label} data-testid={`agent-group-${group}`}>
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} className={({ isActive }) => `ag-sub-tab${isActive ? ' on' : ''}`}>{i.label}</NavLink>
      ))}
    </nav>
  );
}

/** the strip above an existing page */
export function WithGroupNav({ group, role, children }: { group: AgentGroup; role: string | undefined; children: React.ReactNode }) {
  return <>
    <AgentGroupNav group={group} role={role} />
    {children}
  </>;
}
