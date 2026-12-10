import React, { useRef, useState } from 'react';
import { Drawer } from './Drawer';
import { useImportFlow } from '../hooks/useImportFlow';
import { discardImportBatch } from '../api/imports';

/**
 * Generic bulk-upload flow shared by all five importable entities
 * (docs/specs/api-contract.md §6, functional-spec §1.4 "review step" requirement):
 * pick a file → server validates every row → pre-commit summary with
 * per-row errors/diff preview → commit (partial-by-row, never all-or-nothing).
 */
export function BulkUploadDialog({
  entityLabel,
  collectionPath,
  businessId,
  templateHint,
  onClose,
  onCommitted,
}: {
  entityLabel: string;
  collectionPath: string;
  businessId?: string;
  templateHint: React.ReactNode;
  onClose: () => void;
  onCommitted: () => void;
}) {
  const { state, upload, commit, reset } = useImportFlow(collectionPath);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const step =
    state.stage === 'idle'
      ? 1
      : state.stage === 'uploading' || state.stage === 'validating'
      ? 2
      : state.stage === 'review'
      ? 2
      : 3;

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    upload(file, businessId);
  };

  const handleClose = async () => {
    if (state.batch && state.stage === 'review') {
      try {
        await discardImportBatch(state.batch.id);
      } catch {
        // best-effort discard; nothing actionable if it fails
      }
    }
    onClose();
  };

  const validCount = state.batch?.valid_rows ?? state.rows.filter((r) => r.row_status === 'valid').length;
  const invalidCount = state.batch?.failed_rows ?? state.rows.filter((r) => r.row_status === 'invalid').length;

  return (
    <Drawer title={`Bulk upload — ${entityLabel}`} wide onClose={handleClose}>
      <div className="efd-stepper">
        <Step n={1} label="Upload" state={step > 1 ? 'done' : step === 1 ? 'on' : ''} />
        <Bar done={step > 1} />
        <Step n={2} label="Review" state={step > 2 ? 'done' : step === 2 ? 'on' : ''} />
        <Bar done={step > 2} />
        <Step n={3} label="Commit" state={step === 3 ? (state.stage === 'done' ? 'done' : 'on') : ''} />
      </div>

      {state.stage === 'idle' && (
        <>
          <div
            className={`efd-dropzone ${dragging ? 'efd-hot' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFile(e.dataTransfer.files[0]);
            }}
          >
            <p style={{ margin: '0 0 10px' }}>Drag a CSV or XLSX file here, or</p>
            <button type="button" className="efd-btn efd-sm" onClick={() => fileInput.current?.click()}>
              Choose file
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.xlsx"
              style={{ display: 'none' }}
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
          </div>
          <div className="efd-hint" style={{ marginTop: 14 }}>
            {templateHint}
          </div>
        </>
      )}

      {(state.stage === 'uploading' || state.stage === 'validating') && (
        <div className="efd-empty">Validating every row — this stays open until each row has a pass/fail result…</div>
      )}

      {state.stage === 'error' && (
        <div className="efd-empty" style={{ color: 'var(--efd-failed-fg)' }}>
          {state.error}
          <div style={{ marginTop: 10 }}>
            <button type="button" className="efd-btn efd-sm" onClick={reset}>
              Try again
            </button>
          </div>
        </div>
      )}

      {state.stage === 'review' && state.batch && (
        <>
          <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
            <SummaryTile label="Total rows" value={state.batch.total_rows} />
            <SummaryTile label="Valid" value={validCount} tone="verified" />
            <SummaryTile label="Failed" value={invalidCount} tone="failed" />
          </div>
          <div className="efd-tablewrap">
            <table className="efd-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Status</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {state.rows.map((row) => (
                  <tr key={row.row_number}>
                    <td className="efd-num">{row.row_number}</td>
                    <td>
                      <span className={`efd-pill ${row.row_status === 'valid' ? 'efd-st-verified' : 'efd-st-failed'}`}>
                        <span className="efd-pd" />
                        {row.row_status}
                      </span>
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      {row.error_reason && <span style={{ color: 'var(--efd-failed-fg)' }}>{row.error_reason}</span>}
                      {row.warning_reason && (
                        <span style={{ color: 'var(--efd-parked-fg)' }}>⚠ {row.warning_reason}</span>
                      )}
                      {row.diff_preview && (
                        <span className="efd-mono" style={{ color: 'var(--efd-ink-mute)' }}>
                          {Object.entries(row.diff_preview)
                            .map(([field, d]) => `${field}: ${String(d.old)} → ${String(d.new)}`)
                            .join(', ')}
                        </span>
                      )}
                      {!row.error_reason && !row.warning_reason && !row.diff_preview && '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="efd-hint" style={{ marginTop: 12 }}>
            Only the {validCount} valid row{validCount === 1 ? '' : 's'} will be committed; the {invalidCount} failing
            row{invalidCount === 1 ? '' : 's'} will not be applied and can be fixed and re-uploaded separately.
          </div>
        </>
      )}

      {state.stage === 'committing' && <div className="efd-empty">Committing valid rows…</div>}

      {state.stage === 'done' && (
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Upload committed</div>
          <p style={{ color: 'var(--efd-ink-mute)', fontSize: 13 }}>
            {state.result
              ? `${state.result.committed} row${state.result.committed === 1 ? '' : 's'} committed${
                  state.result.failed_during_commit
                    ? `, ${state.result.failed_during_commit} failed during commit`
                    : ''
                }.`
              : 'The batch has finished processing.'}
          </p>
        </div>
      )}

      {state.stage === 'review' && (
        <div className="efd-sheet-foot" style={{ position: 'static', marginTop: 16, padding: 0, borderTop: 'none' }}>
          <button type="button" className="efd-btn" onClick={handleClose}>
            Cancel
          </button>
          <button type="button" className="efd-btn efd-primary" onClick={() => commit()} disabled={validCount === 0}>
            Commit {validCount} valid row{validCount === 1 ? '' : 's'}
          </button>
        </div>
      )}

      {state.stage === 'done' && (
        <div className="efd-sheet-foot" style={{ position: 'static', marginTop: 16, padding: 0, borderTop: 'none' }}>
          <button
            type="button"
            className="efd-btn efd-primary"
            onClick={() => {
              onCommitted();
              onClose();
            }}
          >
            Done
          </button>
        </div>
      )}
    </Drawer>
  );
}

function Step({ n, label, state }: { n: number; label: string; state: string }) {
  return (
    <div className={`efd-stp ${state}`}>
      <span className="efd-n">{n}</span>
      <span className="efd-lb">{label}</span>
    </div>
  );
}

function Bar({ done }: { done: boolean }) {
  return <div className={`efd-bar ${done ? 'efd-done' : ''}`} />;
}

function SummaryTile({ label, value, tone }: { label: string; value: number; tone?: 'verified' | 'failed' }) {
  return (
    <div className="efd-kpi" style={{ flex: 1, padding: '12px 14px' }}>
      <div className="efd-k-lbl">{label}</div>
      <div
        className="efd-k-val"
        style={{ fontSize: 22, color: tone === 'verified' ? 'var(--efd-verified-fg)' : tone === 'failed' ? 'var(--efd-failed-fg)' : undefined }}
      >
        {value}
      </div>
    </div>
  );
}
