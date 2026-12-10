import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EkoLogo, ekoLogoUrl } from '..';

/**
 * Unit guard for the design-foundation brand mark. Proves the ONE contract the
 * assembly step relies on: an accessible <img> of the real Eko asset, scaled per
 * placement, with the white-drop blend applied on light chrome by default.
 */
describe('EkoLogo', () => {
  it('renders an accessible <img> of the bundled Eko asset', () => {
    render(<EkoLogo />);
    const img = screen.getByRole('img', { name: 'Eko' });
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', ekoLogoUrl);
  });

  it('defaults to the app-rail "mark" size with blend enabled', () => {
    const { container } = render(<EkoLogo />);
    const root = container.querySelector('.eko-logo')!;
    expect(root).toHaveClass('eko-logo--mark');
    expect(root).toHaveClass('eko-logo--blend');
    expect(root).not.toHaveAttribute('style');
  });

  it.each([
    ['full', 'eko-logo--full'],
    ['card', 'eko-logo--card'],
    ['mark', 'eko-logo--mark'],
  ] as const)('maps size="%s" to %s', (size, cls) => {
    const { container } = render(<EkoLogo size={size} />);
    expect(container.querySelector('.eko-logo')).toHaveClass(cls);
  });

  it('applies a width override inline and drops the size preset class', () => {
    const { container } = render(<EkoLogo width={200} />);
    const root = container.querySelector('.eko-logo') as HTMLElement;
    expect(root.style.width).toBe('200px');
    expect(root.className).not.toMatch(/eko-logo--(full|card|mark)/);
  });

  it('accepts a CSS-length width string', () => {
    const { container } = render(<EkoLogo width="8rem" />);
    expect((container.querySelector('.eko-logo') as HTMLElement).style.width).toBe(
      '8rem',
    );
  });

  it('omits the blend class when blend={false}', () => {
    const { container } = render(<EkoLogo blend={false} />);
    expect(container.querySelector('.eko-logo')).not.toHaveClass('eko-logo--blend');
  });

  it('honours a custom alt and extra className', () => {
    const { container } = render(<EkoLogo alt="Eko home" className="x-extra" />);
    expect(screen.getByRole('img', { name: 'Eko home' })).toBeInTheDocument();
    expect(container.querySelector('.eko-logo')).toHaveClass('x-extra');
  });
});
