import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppFrame } from '../AppFrame';
import { SHELL_NAV } from '../index';

describe('AppFrame — rail + content chrome around every screen (DESIGN-CHANGE §6.2)', () => {
  it('wraps routed content in the frame and keeps the logo present top-left', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppFrame
          nav={[...SHELL_NAV]}
          user={{ name: 'Ops User' }}
          onSignOut={vi.fn()}
        >
          <div data-testid="routed">a screen</div>
        </AppFrame>
      </MemoryRouter>,
    );
    const shell = screen.getByTestId('app-shell');
    // Logo (ask #3) lives in the rail, the routed screen in the content column.
    expect(within(shell).getByTestId('eko-logo')).toBeInTheDocument();
    expect(within(screen.getByTestId('app-content')).getByTestId('routed')).toBeInTheDocument();
  });
});
