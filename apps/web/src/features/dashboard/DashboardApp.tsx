import React from 'react';
import '../entities/design-tokens.css';
import './dashboard.css';
import type { Session } from '../entities/types';
import { DashboardPage } from './DashboardPage';

export interface DashboardAppProps {
  /**
   * Optional: the host shell's already-resolved real session. When omitted,
   * `DashboardPage` resolves its own via `GET /api/v1/session` — so
   * `<DashboardApp />` (no props) stays valid for a shell that hasn't wired a
   * session-scoped route around `/dashboard` yet.
   */
  viewer?: Session;
}

/**
 * Self-contained entry point for the Segmented Platform Dashboard (PRD §6).
 * Mount `<DashboardApp />` at whatever route the app shell assigns to the
 * dashboard/home screen — like `EntitiesApp`, it has no router dependency so
 * it works whether or not the shell uses one.
 */
export function DashboardApp({ viewer }: DashboardAppProps = {}) {
  return <DashboardPage viewer={viewer} />;
}
