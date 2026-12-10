import React, { useEffect, useRef } from 'react';

/** Centered alert-dialog variant of the entities `Drawer`'s scrim, for a
 * permission-changing confirm (Deactivate) — docs/product/changes/DESIGN-CHANGE.md §3.5. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  confirmTone = 'danger',
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  confirmTone?: 'danger' | 'primary';
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      className="efd-scrim efd-center"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <div className="efd-dialog" role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        <div className="efd-dialog-body">{body}</div>
        {error && (
          <div className="efd-notice efd-notice-danger" role="alert">
            {error}
          </div>
        )}
        <div className="efd-dialog-foot">
          <button type="button" ref={cancelRef} className="efd-btn efd-sm efd-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`efd-btn efd-sm ${confirmTone === 'danger' ? 'efd-danger' : 'efd-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
