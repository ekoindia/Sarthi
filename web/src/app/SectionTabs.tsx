import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { sectionFor, visibleTabs } from './sections';

/**
 * The strip at the top of every page: which section you are in (its name, and the question it answers) and the pages inside it.
 * It reads the app map (sections.ts), so it is always the same list the left bar and the Find box use. Pages with no tabs
 * (Workspace, Settings) and the sign-in page get nothing.
 */
export function SectionTabs({ role }: { role: string | undefined }) {
  const { pathname } = useLocation();
  const section = sectionFor(pathname);
  if (!section) return null;
  const tabs = visibleTabs(section, role);
  // A section with one front page (Partners): its other pages are opened from inside it, so they get a way back instead of a strip.
  if (tabs.length === 1) {
    const home = tabs[0];
    if (pathname === home.to || pathname.startsWith(`${home.to}/`)) return null;
    return (
      <nav className="section-tabs section-tabs--back" aria-label={`${section.title} pages`} data-testid="section-tabs">
        <NavLink to={home.to} className="section-tabs__back" data-testid="section-back">← Back to {section.title}</NavLink>
      </nav>
    );
  }
  if (tabs.length < 2) return null; // a single page needs no strip

  const isOn = (to: string, also?: string[]) => pathname === to || pathname.startsWith(`${to}/`) || (also ?? []).some((a) => pathname.startsWith(a));

  return (
    <nav className="section-tabs" aria-label={`${section.title} pages`} data-testid="section-tabs">
      <div className="section-tabs__title">
        <b>{section.title}</b>
        <span>{section.question}</span>
      </div>
      <div className="section-tabs__row">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} className={isOn(t.to, t.also) ? 'section-tabs__tab on' : 'section-tabs__tab'} data-testid={t.testid} aria-current={isOn(t.to, t.also) ? 'page' : undefined}>
            {t.label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
