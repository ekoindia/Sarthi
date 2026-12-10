import React from 'react';

export function ListHeader({
  eyebrow,
  title,
  description,
  onBulkUpload,
  onCreate,
  createLabel = 'New',
  canCreate = true,
}: {
  eyebrow: string;
  title: string;
  description: React.ReactNode;
  onBulkUpload?: () => void;
  onCreate: () => void;
  createLabel?: string;
  canCreate?: boolean;
}) {
  return (
    <div className="efd-sec-intro">
      <div style={{ flex: 1, minWidth: 260 }}>
        <div className="efd-eyebrow">{eyebrow}</div>
        <div className="efd-h2">{title}</div>
        <p>{description}</p>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 26 }}>
        {onBulkUpload && (
          <button type="button" className="efd-btn efd-sm" onClick={onBulkUpload}>
            ⬆ Bulk upload
          </button>
        )}
        {canCreate && (
          <button type="button" className="efd-btn efd-sm efd-primary" onClick={onCreate}>
            + {createLabel}
          </button>
        )}
      </div>
    </div>
  );
}
