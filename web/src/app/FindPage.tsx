import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FIND_INDEX, allowed, type FindEntry } from './sections';

/** Lower-case words, so "Where are the emails sent" finds "Messages sent". Hindi-style spellings of the common words are accepted too. */
const SYNONYMS: Record<string, string> = { kab: 'when schedule time', bheja: 'sent', bhejna: 'sent', message: 'messages', msg: 'messages', mail: 'email', emails: 'email', calls: 'call', call: 'calls' };
const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9ऀ-ॿ]+/).filter(Boolean);

/** Pages that match what was typed, best first. Empty text lists everything allowed for the role. */
export function searchPages(query: string, role: string | undefined, index: FindEntry[] = FIND_INDEX): FindEntry[] {
  const pool = index.filter((e) => allowed(e.who, role));
  const q = words(query).flatMap((w) => [w, ...(SYNONYMS[w] ? words(SYNONYMS[w]) : [])]);
  if (q.length === 0) return pool;
  const scored = pool.map((e) => {
    const hay = `${e.title} ${e.section} ${e.words}`.toLowerCase();
    const titleHay = e.title.toLowerCase();
    let score = 0;
    for (const w of q) {
      if (titleHay.includes(w)) score += 3;
      else if (hay.includes(w)) score += 1;
    }
    return { e, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.e);
}

/** "Find a page" — press Ctrl+K (or /) anywhere, type what you want, press Enter. */
export function FindPage({ open, onClose, role }: { open: boolean; onClose: () => void; role: string | undefined }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const results = useMemo(() => searchPages(text, role), [text, role]);

  useEffect(() => {
    if (open) { setText(''); setActive(0); setTimeout(() => input.current?.focus(), 0); }
  }, [open]);
  useEffect(() => setActive(0), [text]);

  if (!open) return null;
  const go = (e: FindEntry | undefined) => { if (e) { onClose(); navigate(e.to); } };

  return (
    <div className="find-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} data-testid="find-backdrop">
      <div className="find-box" role="dialog" aria-modal="true" aria-label="Find a page">
        <input
          ref={input}
          className="find-input"
          placeholder="Where do you want to go?  e.g. emails sent, schedule, do not contact"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter') go(results[active]);
          }}
          aria-label="Find a page"
          aria-controls="find-results"
        />
        <ul id="find-results" className="find-list" role="listbox">
          {results.length === 0 && <li className="find-empty">Nothing matches. Try a simpler word, like "messages", "calls" or "settings".</li>}
          {results.map((r, i) => (
            <li key={r.to} role="option" aria-selected={i === active}>
              <button type="button" className={i === active ? 'find-item on' : 'find-item'} onMouseEnter={() => setActive(i)} onClick={() => go(r)}>
                <span className="find-title">{r.title}</span>
                <span className="find-section">{r.section}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="find-foot">↑ ↓ to choose · Enter to open · Esc to close</div>
      </div>
    </div>
  );
}
