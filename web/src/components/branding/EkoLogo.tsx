import React from 'react';
import ekoLogo from '../../assets/eko-kiosk-logo.svg';
import './EkoLogo.css';

/**
 * Named placements for the Eko logo (docs/DESIGN-CHANGE.md §5). Each maps to a
 * fixed width; the aspect ratio is fixed by the asset (never cropped/redrawn).
 *
 *  - `full` (132px): login gradient-aside brand pill
 *  - `card` (96px):  above the login "Sign in" card heading
 *  - `mark` (58px):  top-left of every authenticated screen (app rail)
 */
export type EkoLogoSize = 'full' | 'card' | 'mark';

export interface EkoLogoProps {
  /** Placement preset controlling width. Defaults to `mark` (the app-rail size). */
  size?: EkoLogoSize;
  /**
   * Explicit width override (number → px, or any CSS length). When set it wins
   * over the `size` preset — use for one-off placements not covered above.
   */
  width?: number | string;
  /**
   * Drop the asset's white background with `mix-blend-mode: multiply` so the mark
   * sits cleanly on light chrome. Default `true`. Pass `false` when the logo sits
   * on its own white pill (e.g. the amber login aside) or once Brand supplies a
   * transparent asset.
   */
  blend?: boolean;
  /** Accessible name. Defaults to "Eko". */
  alt?: string;
  /** Extra class names appended to the root. */
  className?: string;
}

/**
 * Renders the REAL Eko brand asset, unchanged — a single `<img>` scaled to the
 * requested placement. This is the ONE brand mark for the whole app (login +
 * top-left of every screen, ask #3). There is deliberately no sun-only/mark-only
 * variant, because cropping the wordmark would be *changing* it.
 *
 * The logo is display-only chrome — it authorises nothing.
 */
export function EkoLogo({
  size = 'mark',
  width,
  blend = true,
  alt = 'Eko',
  className,
}: EkoLogoProps): React.ReactElement {
  const classes = ['eko-logo'];
  if (width == null) classes.push(`eko-logo--${size}`);
  if (blend) classes.push('eko-logo--blend');
  if (className) classes.push(className);

  const style =
    width == null
      ? undefined
      : { width: typeof width === 'number' ? `${width}px` : width };

  return (
    <span className={classes.join(' ')} style={style}>
      <img src={ekoLogo} alt={alt} draggable={false} />
    </span>
  );
}

export default EkoLogo;
