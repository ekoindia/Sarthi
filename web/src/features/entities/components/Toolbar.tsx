import React from 'react';

export function Toolbar({
  search,
  onSearchChange,
  searchPlaceholder = 'Search…',
  count,
  countLabel,
  children,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  count: number;
  countLabel: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="efd-toolbar">
      <div className="efd-search">
        <input
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
        />
      </div>
      {children}
      <span className="efd-tb-count">
        {count} {countLabel}
      </span>
    </div>
  );
}

export function ToolbarSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="efd-tb-filter">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
