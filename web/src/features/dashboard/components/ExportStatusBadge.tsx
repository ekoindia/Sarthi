import React from 'react';
import type { ExportRunStatus, ExportStatusSummary } from '../types';

const STATUS_STYLE: Record<ExportRunStatus, { cls: string; label: string }> = {
  draft: { cls: 'efd-st-running', label: 'Draft' },
  finalized: { cls: 'efd-st-verified', label: 'Finalized' },
  handed_off: { cls: 'efd-st-verified', label: 'Handed off' },
  failed: { cls: 'efd-st-failed', label: 'Failed' },
};

/** api-contract §9.1 `export_status` — the daily `.md` hand-off's reliability signal on the dashboard (functional-spec §7.1). */
export function ExportStatusBadge({ status }: { status: ExportStatusSummary | null }) {
  if (!status) {
    return (
      <span className="efd-pill efd-st-parked">
        <span className="efd-pd" />
        No export yet today
      </span>
    );
  }
  const style = STATUS_STYLE[status.status];
  return (
    <span className={`efd-pill ${style.cls}`} title={status.generated_at ? `Generated ${status.generated_at}` : undefined}>
      <span className="efd-pd" />
      {status.plan_date} · {style.label}
    </span>
  );
}
