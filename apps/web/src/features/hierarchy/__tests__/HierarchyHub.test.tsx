import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../HierarchyPage', () => ({ HierarchyPage: () => <div data-testid="page-map">map</div> }));
vi.mock('../../dashboard/FeedAgentPage', () => ({ FeedAgentPage: () => <div data-testid="page-feed">feed</div> }));
vi.mock('../../dashboard/GrowthPage', () => ({ GrowthPage: () => <div data-testid="page-growth">growth</div> }));
vi.mock('../../dashboard/CspJourneyPage', () => ({ CspJourneyPage: () => <div data-testid="page-journey">journey</div> }));
import { HierarchyHub } from '../HierarchyHub';

const at = (url: string) => render(<MemoryRouter initialEntries={[url]}><HierarchyHub /></MemoryRouter>);

describe('HierarchyHub', () => {
  it('is one page called Hierarchy that opens on Feed an agent, with the map, growth and journeys as its other tabs', () => {
    at('/hierarchy');
    expect(screen.getByRole('heading', { name: 'Hierarchy' })).toBeInTheDocument();
    const names = screen.getAllByRole('tab').map((t) => (t.textContent ?? '').replace(/[‘’]/g, "'"));
    expect(names).toEqual(['Feed an agent', 'Hierarchy map', 'Growing or slipping', "One partner's journey"]);
    expect(screen.getByTestId('hub-tab-feed').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('page-feed')).toBeInTheDocument();
    expect(screen.queryByTestId('page-map')).toBeNull();
  });

  it('a click opens the other tab in place, and a link with ?tab= lands on it', async () => {
    at('/hierarchy');
    await userEvent.click(screen.getByTestId('hub-tab-growth'));
    expect(screen.getByTestId('page-growth')).toBeInTheDocument();
    expect(screen.queryByTestId('page-feed')).toBeNull();
    expect(screen.getByTestId('hub-tab-growth').getAttribute('aria-selected')).toBe('true');
  });

  it('opens the right tab from the address, and falls back to Feed an agent for one it does not know', () => {
    const { unmount } = at('/hierarchy?tab=journey');
    expect(screen.getByTestId('page-journey')).toBeInTheDocument();
    unmount();
    at('/hierarchy?tab=nonsense');
    expect(screen.getByTestId('page-feed')).toBeInTheDocument();
  });
});
