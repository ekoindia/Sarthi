import React from 'react';

export interface ThreePaneLayoutProps {
  /** Panel 2 — the scannable message/plan list column. */
  list: React.ReactNode;
  /** Panel 3 — the reading pane (selected item detail, or an empty prompt). */
  reading: React.ReactNode;
  /**
   * Which pane is in front on narrow screens. `list` keeps the list visible and
   * the reading pane offscreen (back target); `reading` pushes the reading pane
   * in front (deep-link / after a row is picked). Ignored ≥1024px, where both
   * panes are always visible side by side. Defaults to `list`.
   */
  activePane?: 'list' | 'reading';
}

/**
 * The three-panel inbox layout (docs/product/changes/DESIGN-CHANGE.md §5/§6.3, asks #1+#2).
 * Combined with the global rail supplied by `AppFrame`, the full surface is
 * `[rail] [list] [reading]`. This primitive owns only panels 2+3 so the plans
 * feature can fill them without duplicating the rail. Panel 3 updates in place
 * when a row is selected — no full-page nav.
 *
 * Responsive (§6.3): ≥1024px both panes show; below that the reading pane
 * overlays the list (list stays as the back target); below 720px it is a single
 * column that pushes list→detail. The `activePane` prop drives that push.
 */
export function ThreePaneLayout({ list, reading, activePane = 'list' }: ThreePaneLayoutProps) {
  return (
    <div className="inbox" data-testid="three-pane" data-active-pane={activePane}>
      <div className="list" data-testid="pane-list">
        {list}
      </div>
      <div
        className="read"
        data-testid="pane-reading"
        role="region"
        aria-label="Selected item"
        aria-live="polite"
      >
        {reading}
      </div>
    </div>
  );
}
