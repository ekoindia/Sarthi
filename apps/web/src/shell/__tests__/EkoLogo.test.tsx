import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EkoLogo } from '../EkoLogo';

describe('EkoLogo — the real brand asset, unchanged (DESIGN-CHANGE §5)', () => {
  it('renders a single <img> of the bundled Eko asset with an accessible name', () => {
    render(<EkoLogo />);
    const img = screen.getByRole('img', { name: 'Eko' });
    expect(img).toBeInTheDocument();
    // Vite resolves the import to the bundled asset path — never an inline redraw.
    expect(img.getAttribute('src')).toMatch(/eko(-kiosk)?-logo/);
  });

  it('defaults to the rail "mark" width (58px) and tags the placement', () => {
    render(<EkoLogo />);
    const wrap = screen.getByTestId('eko-logo');
    expect(wrap.className).toContain('eko-logo--mark');
    expect(wrap.style.width).toBe('58px');
  });

  it('sizes per named placement without re-drawing the asset', () => {
    const { rerender } = render(<EkoLogo size="full" />);
    expect(screen.getByTestId('eko-logo').style.width).toBe('132px');
    rerender(<EkoLogo size="cardmk" />);
    expect(screen.getByTestId('eko-logo').style.width).toBe('96px');
  });

  it('accepts an explicit pixel width', () => {
    render(<EkoLogo size={200} />);
    expect(screen.getByTestId('eko-logo').style.width).toBe('200px');
  });

  it('can be made decorative with an empty alt', () => {
    render(<EkoLogo alt="" />);
    expect(screen.queryByRole('img', { name: 'Eko' })).toBeNull();
  });
});
