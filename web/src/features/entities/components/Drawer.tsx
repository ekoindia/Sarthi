import React, { useEffect } from 'react';

export function Drawer({
  title,
  context,
  wide,
  onClose,
  children,
  footer,
}: {
  title: string;
  context?: string;
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="efd-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`efd-sheet ${wide ? 'efd-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="efd-sheet-head">
          <div>
            <h3>{title}</h3>
            {context && <div className="efd-ctx">{context}</div>}
          </div>
          <button type="button" className="efd-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="efd-sheet-body">{children}</div>
        {footer && <div className="efd-sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}
