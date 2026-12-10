import React, { useState } from 'react';
import './fold.css';


const KEY = 'tara.dashboard.open';
const read = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const write = (ids: string[]) => { try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* not remembering is fine */ } };

/**
 * A part of a page that stays closed until it is wanted: one line with its name and what is inside, and a click opens it. What is open is remembered in this
 * browser. Its content is not built until it is opened, so a closed part costs nothing to load.
 */
export function Fold({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(() => read().includes(id));
  const toggle = () => {
    const next = !open;
    setOpen(next);
    const ids = read().filter((x) => x !== id);
    write(next ? [...ids, id] : ids);
  };
  return (
    <section className={`fold${open ? ' open' : ''}`} data-testid={`fold-${id}`}>
      <button type="button" className="fold-head" aria-expanded={open} aria-controls={`fold-body-${id}`} onClick={toggle}>
        <span className="fold-title">{title}</span>
        {hint && <span className="fold-hint">{hint}</span>}
        <span className="fold-go" aria-hidden="true">{open ? 'Hide' : 'Open'}<i /></span>
      </button>
      {open && <div id={`fold-body-${id}`} className="fold-body">{children}</div>}
    </section>
  );
}

export default Fold;
