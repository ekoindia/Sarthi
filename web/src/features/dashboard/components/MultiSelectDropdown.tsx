import React, { useEffect, useRef, useState } from 'react';

export interface MultiSelectOption {
  value: string;
  label: string;
}

/**
 * A real multi-select dropdown: a closed button showing a compact summary
 * ("All businesses" / "SBI Kiosk" / "2 selected") that opens a checkbox
 * list on click. Replaces both the old always-expanded pill row (too much
 * vertical space for a filter bar) and a native `<select multiple>` (poor
 * UX — nothing on screen hints at ctrl/cmd-click, and most browsers render
 * it as a multi-line listbox that looks broken next to single-line
 * dropdowns). `selected: []` means "all" (nothing excluded), matching this
 * filter's existing semantics elsewhere in the app.
 */
export function MultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const allSelected = selected.length === 0;
  const summary = allSelected
    ? `All ${label.toLowerCase()}`
    : selected.length === 1
      ? options.find((o) => o.value === selected[0])?.label ?? selected[0]
      : `${selected.length} selected`;

  function toggle(value: string) {
    const next = selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value];
    onChange(next.length === options.length ? [] : next);
  }

  return (
    <div className="efd-msd" ref={rootRef}>
      <button
        type="button"
        className="efd-select efd-msd__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="efd-msd__summary">{summary}</span>
        <span className="efd-msd__caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="efd-msd__panel" role="listbox" aria-label={label}>
          <label className="efd-msd__opt">
            <input type="checkbox" checked={allSelected} onChange={() => onChange([])} />
            All {label.toLowerCase()}
          </label>
          <div className="efd-msd__sep" />
          {options.map((o) => (
            <label key={o.value} className="efd-msd__opt">
              <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
