import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { ThreePaneLayout } from '../ThreePaneLayout';

describe('ThreePaneLayout — the inbox list + reading pane (DESIGN-CHANGE §6.3)', () => {
  it('renders both the list slot and the reading slot', () => {
    render(
      <ThreePaneLayout
        list={<div data-testid="rows">rows</div>}
        reading={<div data-testid="detail">detail</div>}
      />,
    );
    expect(within(screen.getByTestId('pane-list')).getByTestId('rows')).toBeInTheDocument();
    expect(within(screen.getByTestId('pane-reading')).getByTestId('detail')).toBeInTheDocument();
  });

  it('exposes the reading pane as a polite live region so selection is announced', () => {
    render(<ThreePaneLayout list={null} reading="Select a plan to review" />);
    const pane = screen.getByTestId('pane-reading');
    expect(pane).toHaveAttribute('aria-live', 'polite');
    expect(pane).toHaveAttribute('role', 'region');
  });

  it('drives the mobile push via data-active-pane (defaults to the list)', () => {
    const { rerender } = render(<ThreePaneLayout list={null} reading={null} />);
    expect(screen.getByTestId('three-pane')).toHaveAttribute('data-active-pane', 'list');
    rerender(<ThreePaneLayout list={null} reading={null} activePane="reading" />);
    expect(screen.getByTestId('three-pane')).toHaveAttribute('data-active-pane', 'reading');
  });
});
