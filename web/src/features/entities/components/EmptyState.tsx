import React from 'react';

export function EmptyState({ message }: { message: string }) {
  return <div className="efd-empty">{message}</div>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="efd-empty" style={{ color: 'var(--efd-failed-fg)' }}>
      {message}
      {onRetry && (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="efd-btn efd-sm" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
