import React from 'react';

export function KpiTile({
  label,
  value,
  unit,
  sub,
  tone,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  sub?: React.ReactNode;
  tone?: 'up' | 'down' | 'alert';
  onClick?: () => void;
}) {
  return (
    <div
      className="efd-kpi"
      onClick={onClick}
      style={onClick ? { cursor: 'pointer' } : undefined}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div className="efd-k-lbl">{label}</div>
      <div className="efd-k-val">
        {value}
        {unit && <small> {unit}</small>}
      </div>
      {sub && (
        <div className={`efd-k-sub ${tone === 'up' ? 'efd-trend-up' : tone === 'down' || tone === 'alert' ? 'efd-trend-dn' : ''}`}>
          {sub}
        </div>
      )}
    </div>
  );
}

export function KpiRow({ children }: { children: React.ReactNode }) {
  return <div className="efd-kpis">{children}</div>;
}
