import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { EkoLogo } from './EkoLogo';
import { ShellIcon, isShellIconName, type ShellIconName } from './icons';

/**
 * One entry in the global rail nav. `icon` is either a built-in glyph name
 * (dashboard/entities/plans/settings) or any custom node. Role-gating is the
 * caller's job — it passes only the items this viewer may see (§6.2: Settings
 * stays operator/business_admin only), so the rail itself authorises nothing.
 */
export interface RailNavItem {
  to: string;
  label: string;
  icon: ShellIconName | React.ReactNode;
  testid?: string;
  /** Exact-match active (react-router `end`). Defaults to false. */
  end?: boolean;
  /** A small count shown on the icon (things that need a person). Hidden when empty or 0. */
  badge?: number | null;
  /** Other pages that belong to this item: it stays highlighted while any of them is open (e.g. /plans under Agents). */
  alsoActiveFor?: string[];
}

export interface RailUser {
  name: string;
  /** Avatar initials. Derived from `name` when omitted. */
  initials?: string;
  /** Tooltip detail, e.g. the role. Optional. */
  title?: string;
}

export interface AppRailProps {
  /** Opens the "Find a page" box. Shown as a button above the user's initials when given. */
  onFind?: () => void;
  nav: RailNavItem[];
  user: RailUser;
  onSignOut: () => void;
}

function deriveInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * The 76px frosted global icon rail (docs/product/changes/DESIGN-CHANGE.md §5, §6.2). The real
 * Eko logo is pinned top-left (ask #3 — satisfied for every authenticated
 * route/role because the rail wraps all of them), then icon+label nav items,
 * then the user avatar + sign-out pinned to the bottom. The active item uses the
 * single §3.7 selection accent (soft amber tint + 3px left-edge bar), driven by
 * react-router's own active state so it always matches the current route.
 */
export function AppRail({ nav, user, onSignOut, onFind }: AppRailProps) {
  const initials = user.initials ?? deriveInitials(user.name);
  const { pathname } = useLocation();
  return (
    <nav className="rail" aria-label="Primary" data-testid="app-rail">
      <div className="rail__logo" title="Eko">
        <EkoLogo size="mark" />
      </div>

      <div className="rail__nav">
        {nav.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => (isActive || (item.alsoActiveFor ?? []).some((q) => pathname === q || pathname.startsWith(`${q}/`)) ? 'rnav on' : 'rnav')}
            data-testid={item.testid}
            aria-label={item.label}
          >
            {typeof item.icon === 'string' && isShellIconName(item.icon) ? (
              <ShellIcon name={item.icon} />
            ) : (
              item.icon
            )}
            <small>{item.label}</small>
            {item.badge ? <span className="rnav__badge" role="status" aria-label={`${item.badge} need attention`}>{item.badge > 99 ? '99+' : item.badge}</span> : null}
          </NavLink>
        ))}
      </div>

      <div className="rail__spacer" />

      {onFind && (
        <button type="button" className="rnav rnav--button" onClick={onFind} data-testid="nav-find" aria-label="Find a page (Ctrl+K)" title="Find a page (Ctrl+K)">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4.5 4.5" />
          </svg>
          <small>Find</small>
        </button>
      )}

      <div className="rail__foot">
        <div className="avatar" title={user.title ?? user.name} data-testid="app-user">
          {initials}
        </div>
        <button
          type="button"
          className="rail__signout"
          data-testid="sign-out"
          onClick={onSignOut}
        >
          Sign out
        </button>
      </div>
    </nav>
  );
}
