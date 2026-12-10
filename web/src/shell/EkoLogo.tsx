import React from 'react';
import ekoLogo from './eko-kiosk-logo.svg';

/**
 * The Eko Kiosk brand mark — the real "Eko Kiosk" wordmark+icon pulled from
 * kiosk.eko.in (this app IS the Kiosk/CSP-network product's own operator
 * console, so it carries that specific mark, not the generic "eko" one).
 * Native SVG transparency, so it sits cleanly on any surface with no blend
 * trick needed. Only ever scaled: the component picks a width per placement
 * and the asset's own aspect ratio (231.65×136.85) fixes the height.
 */
export type EkoLogoSize = 'full' | 'cardmk' | 'mark';

const WIDTHS: Record<EkoLogoSize, number> = {
  full: 132, // login gradient pill
  cardmk: 96, // login form card
  mark: 58, // top-left of every app screen (the rail)
};

export interface EkoLogoProps {
  /** Named placement (sets a width) or an explicit pixel width. Defaults to `mark`. */
  size?: EkoLogoSize | number;
  className?: string;
  /**
   * Accessible name. Defaults to "Eko". The logo is display-only chrome and
   * authorises nothing (§6.2); pass `alt=""` to make it decorative where a
   * nearby text label already names the brand.
   */
  alt?: string;
}

export function EkoLogo({ size = 'mark', className, alt = 'Eko' }: EkoLogoProps) {
  const width = typeof size === 'number' ? size : WIDTHS[size];
  const named = typeof size === 'string' ? ` eko-logo--${size}` : '';
  return (
    <span
      className={`eko-logo${named}${className ? ` ${className}` : ''}`}
      style={{ width }}
      data-testid="eko-logo"
    >
      <img src={ekoLogo} alt={alt} width={232} height={137} draggable={false} />
    </span>
  );
}
