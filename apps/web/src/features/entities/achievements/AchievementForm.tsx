import React, { useEffect, useState } from 'react';
import { Drawer } from '../components/Drawer';
import { DateField, Field, NumberField, SelectField, TextAreaField } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import { listGoals } from '../api/goals';
import type { AchievementInput, Goal } from '../types';

const today = () => new Date().toISOString().slice(0, 10);

export function AchievementForm({
  businessId,
  businessName,
  presetGoal,
  onSubmit,
  onClose,
}: {
  businessId?: string;
  businessName?: string;
  presetGoal?: Goal;
  onSubmit: (input: AchievementInput) => Promise<void>;
  onClose: () => void;
}) {
  const [goalOptions, setGoalOptions] = useState<Goal[]>(presetGoal ? [presetGoal] : []);
  const [goalId, setGoalId] = useState(presetGoal?.id ?? '');
  const [value, setValue] = useState<number | ''>('');
  const [occurredOn, setOccurredOn] = useState(today());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (presetGoal || !businessId) return;
    listGoals({ business_id: businessId, status: 'active', limit: 200 }).then((res) => setGoalOptions(res.data));
  }, [businessId, presetGoal]);

  const selectedGoal = goalOptions.find((g) => g.id === goalId) ?? presetGoal;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalId) {
      setError('Select a Goal.');
      return;
    }
    if (value === '' || Number(value) < 0) {
      setError('Observed Value must be ≥ 0.');
      return;
    }
    if (new Date(occurredOn).getTime() > Date.now()) {
      setError('As-of Date cannot be in the future.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        business_id: businessId,
        goal_id: goalId,
        occurred_on: occurredOn,
        value: Number(value),
        value_kind: 'absolute',
        note: note || null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Failed to record Achievement.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title="Record Achievement"
      context={businessName}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="achievement-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Record'}
          </button>
        </>
      }
    >
      <form id="achievement-form" onSubmit={handleSubmit}>
        {error && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {error}
          </div>
        )}
        <Field label="Goal" required>
          <SelectField
            value={goalId}
            disabled={!!presetGoal}
            onChange={(e) => setGoalId(e.target.value)}
            options={[{ value: '', label: '— select an active/paused goal —' }, ...goalOptions.map((g) => ({ value: g.id, label: g.title }))]}
          />
        </Field>
        <Field
          label="Observed Value"
          required
          hint={`The absolute observed measure as of the date below, not a delta${
            selectedGoal ? ` (unit: ${selectedGoal.unit})` : ''
          }.`}
        >
          <NumberField value={value} onChange={(e) => setValue(e.target.value === '' ? '' : Number(e.target.value))} min={0} step={0.01} />
        </Field>
        <Field label="As-of Date" required>
          <DateField value={occurredOn} max={today()} onChange={(e) => setOccurredOn(e.target.value)} />
        </Field>
        <Field label="Note" hint="e.g. corrected after distributor reconciliation">
          <TextAreaField value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </form>
    </Drawer>
  );
}
