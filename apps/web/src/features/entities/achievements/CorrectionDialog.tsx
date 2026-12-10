import React, { useState } from 'react';
import { Drawer } from '../components/Drawer';
import { Field, NumberField, TextAreaField } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import type { Achievement } from '../types';

/**
 * Historical Correction (functional-spec §5.6) — Platform Operator only,
 * for a closed period / terminal Goal. Supersedes the row rather than
 * overwriting it and always requires a reason (audited distinctly).
 */
export function CorrectionDialog({
  achievement,
  onSubmit,
  onClose,
}: {
  achievement: Achievement;
  onSubmit: (value: number, reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState<number>(achievement.value);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('A reason is required for a historical correction.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(value, reason);
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Correction failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title="Historical Correction"
      context={`${achievement.occurred_on} · was ${achievement.value}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="correction-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Submit correction'}
          </button>
        </>
      }
    >
      <form id="correction-form" onSubmit={handleSubmit}>
        {error && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {error}
          </div>
        )}
        <div className="efd-hint" style={{ marginBottom: 14 }}>
          This closed period / terminal Goal cannot be edited directly — the existing record will be superseded
          (never overwritten) and this correction will be separately flagged in the audit trail. It will not
          re-trigger nudge planning; it only affects historical reporting accuracy.
        </div>
        <Field label="Corrected Value" required>
          <NumberField value={value} onChange={(e) => setValue(Number(e.target.value))} min={0} step={0.01} />
        </Field>
        <Field label="Reason" required>
          <TextAreaField value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Upstream feed double-counted 2026-08-11's cash-outs" />
        </Field>
      </form>
    </Drawer>
  );
}
