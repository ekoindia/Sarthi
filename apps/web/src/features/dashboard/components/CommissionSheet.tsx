import React, { useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import { fullMonth as fm } from '../../../ui/format';

export interface RmRow { rm: string; estimate_inr: number | null; actual_inr: number | null; error_pct: number | null }
interface Preview {
  ok: boolean; error?: string; headings?: string[]; saved?: boolean;
  mapping?: { code: string; commission: string; product: string | null; month: string | null };
  rows?: number; csps?: number; skipped?: number; total_inr?: number; estimate_inr?: number | null; error_pct?: number | null; unmapped_csps?: number; by_rm?: RmRow[];
}

const inr = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `₹${Math.round(v).toLocaleString('en-IN')}`);
/** how far the estimate was from the real figure, in words */
export const errWords = (e: number | null | undefined) => (e === null || e === undefined ? '—' : e === 0 ? 'exact' : `${Math.abs(e)}% ${e < 0 ? 'below' : 'above'} the actual`);

/** Estimate and real commission of each RM, side by side. */
export function RmCompare({ rows, actual }: { rows: RmRow[]; actual: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div className="cc-scroll">
      <table className="cc-table" aria-label="By RM">
        <thead><tr><th>RM</th><th>Estimate</th>{actual && <><th>Real</th><th>Estimate vs real</th></>}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.rm}><td><b>{r.rm}</b></td><td>{inr(r.estimate_inr)}</td>{actual && <><td>{inr(r.actual_inr)}</td><td className={r.error_pct !== null && Math.abs(r.error_pct) > 8 ? 'bad' : ''}>{errWords(r.error_pct)}</td></>}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/**
 * The commission sheet SBI sends for a month that has ended. It is read by its column headings, set beside TARA's estimate (the total and each RM) and only saved when confirmed.
 * Once saved, the ended month's card shows the real figure beside the estimate.
 */
export function CommissionSheet({ businessId, month, onSaved }: { businessId: string; month: string; onSaved: () => void }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = fm(month);

  const read = (f: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] ?? ''); r.onerror = () => reject(new Error('The file could not be read.')); r.readAsDataURL(f); });
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setError(null); setP(null); setBusy(true);
    try {
      const data = await read(f);
      setFile({ name: f.name, data });
      setP(await apiRequest<Preview>('/commission/sheet/preview', { method: 'POST', body: { businessId, filename: f.name, data, month } }).catch((e: { message?: string }) => ({ ok: false, error: e.message ?? 'The sheet could not be read.' } as Preview)));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try { const r = await apiRequest<Preview>('/commission/sheet', { method: 'POST', body: { businessId, filename: file.name, data: file.data, month } }); setP(r); if (r.saved) onSaved(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="cc-sheet" data-testid={`cc-sheet-${month}`}>
      <div className="cc-line"><b>Have {label}'s commission sheet?</b> Upload it (Excel or CSV) and the real figure is set beside the estimate. It is read by its column headings and checked before anything is saved. If SBI's own report reaches the server first, it is picked up by itself.</div>
      <input type="file" accept=".xlsx,.csv" aria-label={`Commission sheet for ${label}`} data-testid="cc-file" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
      {busy && <span className="cc-mute" aria-busy="true"> Reading…</span>}
      {error && <div className="cc-err" role="alert">{error}</div>}
      {p && !p.ok && <div className="cc-err" role="alert" data-testid="cc-sheet-error">{p.error}{p.headings && p.headings.length > 0 ? <> The headings it saw: <b>{p.headings.join(', ')}</b>.</> : null}</div>}
      {p && p.ok && (
        <div className="cc-sheet-preview" data-testid="cc-sheet-preview">
          <div className="cc-line">Sheet total <b>{inr(p.total_inr)}</b> ({(p.rows ?? 0).toLocaleString('en-IN')} rows, {(p.csps ?? 0).toLocaleString('en-IN')} CSPs) against our estimate <b>{inr(p.estimate_inr)}</b>: the estimate was <b>{errWords(p.error_pct)}</b>.</div>
          {p.mapping && <div className="cc-note cc-note--dark">Columns used: CSP code = <b>{p.mapping.code}</b>, commission = <b>{p.mapping.commission}</b>{p.mapping.product ? <>, product = <b>{p.mapping.product}</b></> : null}{p.mapping.month ? <>, month = <b>{p.mapping.month}</b></> : null}.{p.unmapped_csps ? ` ${p.unmapped_csps} CSP codes are not in TARA and are grouped under "Unmapped".` : ''}{p.skipped ? ` ${p.skipped} rows were skipped (totals or blanks).` : ''}</div>}
          {p.by_rm && <RmCompare rows={p.by_rm} actual />}
          {p.saved ? <div className="cc-saved" role="status">Saved as the real commission for {label}.</div> : <button type="button" className="cc-save" onClick={save} disabled={busy} data-testid="cc-save">Save as {label}'s real commission</button>}
        </div>
      )}
    </div>
  );
}
