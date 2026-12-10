/**
 * Three-panel app shell w/ top-left logo — public module interface.
 *
 * The assembly step (compose-frontend) wires these in without editing this
 * folder: it renders its authenticated route table inside <AppFrame> (which
 * supplies the global rail + top-left Eko logo for every screen, ask #3), uses
 * <ThreePaneLayout> for the Plans inbox (asks #1+#2), and drops <EkoLogo> on the
 * login screen. Nothing here authorises anything — role-gating the nav is the
 * caller's job (see SHELL_NAV note below).
 */
export { EkoLogo } from './EkoLogo';
export type { EkoLogoProps, EkoLogoSize } from './EkoLogo';

export { AppFrame } from './AppFrame';
export type { AppFrameProps } from './AppFrame';

export { AppRail } from './AppRail';
export type { AppRailProps, RailNavItem, RailUser } from './AppRail';

export { ThreePaneLayout } from './ThreePaneLayout';
export type { ThreePaneLayoutProps } from './ThreePaneLayout';

export { ShellIcon, isShellIconName } from './icons';
export type { ShellIconName } from './icons';

import type { RailNavItem } from './AppRail';

/**
 * The canonical rail nav items (labels, routes, icons, and the existing stable
 * test-ids). The Settings route is role-gated (operator / business_admin only,
 * §6.2) — the CALLER filters it out for other roles before passing `nav` to
 * <AppFrame>; this constant does not gate anything itself.
 */
export const SHELL_NAV: readonly RailNavItem[] = [
  { to: '/dashboard', label: 'Home', icon: 'dashboard', testid: 'nav-dashboard' },
  { to: '/entities', label: 'Entities', icon: 'entities', testid: 'nav-entities' },
  { to: '/plans', label: 'Plans', icon: 'plans', testid: 'nav-plans' },
  { to: '/settings', label: 'Settings', icon: 'settings', testid: 'nav-settings' },
];
