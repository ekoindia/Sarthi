import { describe, it, expect } from 'vitest';
import { SECTIONS, sectionFor, visibleSections, visibleTabs } from '../sections';
import { searchPages } from '../FindPage';

describe('app map (sections.ts)', () => {
  it('every tab path belongs to exactly one section', () => {
    const seen = new Map<string, string>();
    for (const s of SECTIONS) for (const t of s.tabs) {
      expect(seen.has(t.to), `${t.to} listed twice`).toBe(false);
      seen.set(t.to, s.key);
      expect(sectionFor(t.to)?.key).toBe(s.key);
    }
  });
  it('every Find entry opens a page that has a home section', () => {
    for (const e of searchPages('', 'operator')) expect(sectionFor(e.to.split('?')[0]), e.to).not.toBeNull();
  });
  it('a standard user sees no staff-only pages', () => {
    expect(visibleSections('standard_user').map((s) => s.key)).toEqual(['today', 'messages', 'partners', 'agents']);
    const messages = SECTIONS.find((s) => s.key === 'messages')!;
    expect(visibleTabs(messages, 'standard_user').map((t) => t.to)).toEqual(['/messages']);
  });
  it('plain words find the right page', () => {
    expect(searchPages('kab email', 'operator')[0].to).toBe('/schedule');
    expect(searchPages('cost', 'operator')[0].to).toBe('/dashboard');
  });
});
