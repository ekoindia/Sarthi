import React from 'react';

export function Field({
  label,
  required,
  error,
  hint,
  full,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string | null;
  hint?: string;
  full?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`efd-field ${error ? 'efd-err' : ''} ${full ? 'efd-full' : ''}`}>
      <label>
        {label} {required && <span className="efd-req">*</span>}
      </label>
      {children}
      {error && <div className="efd-msg-err">{error}</div>}
      {hint && !error && <div className="efd-hint">{hint}</div>}
    </div>
  );
}

export function TextField(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input type="text" {...props} />;
}

export function NumberField(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input type="number" {...props} />;
}

export function DateField(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input type="date" {...props} />;
}

export function TextAreaField(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} />;
}

export function SelectField({
  options,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { options: Array<{ value: string; label: string }> }) {
  return (
    <select {...props}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function SwitchField({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <button
        type="button"
        className={`efd-switch ${checked ? 'efd-on' : ''}`}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      />
      {label && <span style={{ fontSize: 13 }}>{label}</span>}
    </div>
  );
}

export function ChipMultiSelect({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: string; label: string }>;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const toggle = (v: string) => {
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  };
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => toggle(o.value)}
            className="efd-tag"
            style={
              on
                ? { borderColor: 'var(--efd-brand)', background: 'var(--efd-brand-soft)', color: 'var(--efd-brand-strong)' }
                : undefined
            }
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
