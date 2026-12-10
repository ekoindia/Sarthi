import React from 'react';

/**
 * The line icons used by the global rail nav (docs/DESIGN-CHANGE.md §6.2 —
 * "Nav items become icon + label"). Kept as inline SVG (no icon-font / external
 * asset) so the rail stays self-contained and re-colours from `currentColor`,
 * matching the §3.7 selection accent. Stroke geometry is copied verbatim from
 * `prototype/redesign.html`'s rail so the built rail matches the approved mock.
 */
export type ShellIconName =
  | 'dashboard'
  | 'entities'
  | 'plans'
  | 'settings'
  | 'jobs'
  | 'sheetSync'
  | 'agentActivity'
  | 'context'
  | 'onboarding'
  | 'pipeline'
  | 'messages'
  | 'journey';

const paths: Record<ShellIconName, React.ReactNode> = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  entities: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  plans: (
    <>
      <path d="M3 7l9 6 9-6" />
      <rect x="3" y="5" width="18" height="14" rx="2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12a7 7 0 0 0 .1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6A7 7 0 0 0 19 12z" />
    </>
  ),
  // Automation rules that fire on their own — a bolt reads as "runs by itself".
  jobs: <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z" strokeLinejoin="round" />,
  // Two curved arrows forming a cycle — the same "sync" shape used everywhere.
  sheetSync: (
    <>
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
      <path d="M3 21v-5h5" />
    </>
  ),
  // A pulse/heartbeat line — "activity" over time, matching the report's own subject.
  agentActivity: <path d="M3 12h4l2.5 7 4-14 2.5 7h5" />,
  // Concentric rings — focus/signal, matching the Context page's own subject.
  context: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  // A plus inside a frame — the one unambiguous "create new" glyph.
  onboarding: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  // Nodes connected by lines — agents "talking to each other", the live
  // pipeline page's own subject.
  pipeline: (
    <>
      <circle cx="5" cy="6" r="2.2" />
      <circle cx="5" cy="18" r="2.2" />
      <circle cx="19" cy="12" r="2.2" />
      <path d="M7 6.8 17 11.3M7 17.2 17 12.7" />
    </>
  ),
  // A paper-plane send arrow — sent messages, distinct from the Plans
  // envelope shape (this page is about what already went OUT).
  messages: <path d="M3 11l18-8-8 18-2-8-8-2z" strokeLinejoin="round" />,
  // A footprint trail — one CSP's own step-by-step path through the agents.
  journey: (
    <>
      <circle cx="6" cy="5" r="1.6" />
      <circle cx="12" cy="10" r="1.6" />
      <circle cx="9" cy="16" r="1.6" />
      <circle cx="17" cy="19" r="1.6" />
      <path d="M6 6.6 12 9.6M11 11.4 9.4 14.6M10.4 16.6 16 18.4" strokeDasharray="1 2.4" />
    </>
  ),
};

/** A single nav glyph. `name` selects a built-in icon; unknown names render nothing. */
export function ShellIcon({ name }: { name: ShellIconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function isShellIconName(value: string): value is ShellIconName {
  return value in paths;
}
