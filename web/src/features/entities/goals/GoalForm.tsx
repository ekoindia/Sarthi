import React, { useEffect, useState } from 'react';
import { Drawer } from '../components/Drawer';
import { Field, DateField, NumberField, SelectField, TextAreaField, TextField } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import { listMicroEntrepreneurs } from '../api/microEntrepreneurs';
import { listProductsActivities } from '../api/productsActivities';
import type { BaselineMode, Direction, Goal, GoalInput, GoalType, Metric, Priority, Unit } from '../types';

const METRIC_OPTIONS: Array<{ value: Metric; label: string }> = [
  { value: 'txn_value', label: 'Transaction value' },
  { value: 'txn_count', label: 'Transaction count' },
  { value: 'earnings', label: 'Earnings' },
  { value: 'balance_amount', label: 'Balance amount' },
  { value: 'doc_submitted', label: 'Documents submitted' },
  { value: 'training_completed', label: 'Training completed' },
  { value: 'custom', label: 'Custom' },
];
const UNIT_OPTIONS: Array<{ value: Unit; label: string }> = [
  { value: 'inr', label: '₹ (INR)' },
  { value: 'count', label: 'Count' },
  { value: 'percent', label: 'Percent' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'days', label: 'Days' },
];
const PRIORITY_OPTIONS: Array<{ value: Priority; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];
const DIRECTION_OPTIONS: Array<{ value: Direction; label: string }> = [
  { value: 'increase', label: 'Increase' },
  { value: 'decrease', label: 'Decrease' },
  { value: 'maintain', label: 'Maintain' },
];

export function GoalForm({
  initial,
  businessId,
  businessName,
  onSubmit,
  onClose,
}: {
  initial?: Goal;
  businessId?: string;
  businessName?: string;
  onSubmit: (input: GoalInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [meOptions, setMeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [paOptions, setPaOptions] = useState<Array<{ value: string; label: string }>>([]);

  useEffect(() => {
    if (!businessId) return;
    listMicroEntrepreneurs({ business_id: businessId, status: 'active', limit: 200 }).then((res) =>
      setMeOptions(res.data.map((m) => ({ value: m.id, label: `${m.full_name} (${m.external_ref})` }))),
    );
    listProductsActivities({ business_id: businessId, is_active: true, limit: 200 }).then((res) =>
      setPaOptions(res.data.map((p) => ({ value: p.id, label: p.name }))),
    );
  }, [businessId]);

  const [values, setValues] = useState<GoalInput>({
    external_ref: initial?.external_ref ?? '',
    micro_entrepreneur_id: initial?.micro_entrepreneur_id ?? '',
    product_activity_id: initial?.product_activity_id ?? '',
    title: initial?.title ?? '',
    goal_type: initial?.goal_type ?? 'monthly_recurring',
    metric: initial?.metric ?? 'txn_value',
    target_value: initial?.target_value ?? 0,
    unit: initial?.unit ?? 'inr',
    direction: initial?.direction ?? 'increase',
    baseline_mode: initial?.baseline_mode ?? 'absolute',
    baseline_value: initial?.baseline_value ?? null,
    growth_pct: initial?.growth_pct ?? null,
    period: initial?.period ?? 'monthly',
    period_anchor_day: initial?.period_anchor_day ?? 1,
    recurs_until: initial?.recurs_until ?? '',
    due_date: initial?.due_date ?? '',
    starts_on: initial?.starts_on ?? new Date().toISOString().slice(0, 10),
    priority: initial?.priority ?? 'normal',
    notes: initial?.notes ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const set = <K extends keyof GoalInput>(key: K, value: GoalInput[K]) => setValues((prev) => ({ ...prev, [key]: value }));
  const isMonthly = values.goal_type === 'monthly_recurring';

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!values.title.trim()) next.title = 'Title is required.';
    if (!values.micro_entrepreneur_id && !isEdit) next.micro_entrepreneur_id = 'Select a Micro-entrepreneur.';
    if (!values.product_activity_id && !isEdit) next.product_activity_id = 'Select a Product/Activity.';
    if (!(values.target_value > 0)) next.target_value = 'Target must be greater than 0.';
    if (isMonthly && values.baseline_mode === 'growth_pct' && !(values.growth_pct && values.growth_pct > 0)) {
      next.growth_pct = 'Growth % is required and must be > 0 when using Growth-% baseline mode.';
    }
    if (!isMonthly && !values.due_date) {
      next.due_date = 'Deadline is required for a One-time goal.';
    }
    if (!isMonthly && values.due_date && !isEdit) {
      const due = new Date(values.due_date);
      if (due.getTime() <= Date.now()) next.due_date = 'Deadline must be a future date.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setSaving(true);
    setFormError(null);
    try {
      const payload: GoalInput = { ...values, business_id: businessId };
      if (isMonthly) {
        payload.due_date = undefined;
      } else {
        payload.period = undefined;
        payload.period_anchor_day = undefined;
        payload.recurs_until = undefined;
        payload.baseline_mode = undefined;
        payload.growth_pct = undefined;
      }
      await onSubmit(payload);
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.fieldErrors?.length) {
        const next: Record<string, string> = {};
        for (const fe of err.fieldErrors) next[fe.field] = fe.reason;
        setErrors(next);
      } else {
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save Goal.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={isEdit ? 'Edit Goal' : 'New Goal'}
      context={businessName}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="goal-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create Goal'}
          </button>
        </>
      }
    >
      <form id="goal-form" onSubmit={handleSubmit} noValidate>
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          <div className="efd-form-sec efd-first">Who &amp; what</div>
          <Field label="Micro-entrepreneur" required error={errors.micro_entrepreneur_id}>
            <SelectField
              value={values.micro_entrepreneur_id ?? ''}
              disabled={isEdit}
              onChange={(e) => set('micro_entrepreneur_id', e.target.value)}
              options={[{ value: '', label: '— select —' }, ...meOptions]}
            />
          </Field>
          <Field label="Product / Activity" required error={errors.product_activity_id}>
            <SelectField
              value={values.product_activity_id ?? ''}
              disabled={isEdit}
              onChange={(e) => set('product_activity_id', e.target.value)}
              options={[{ value: '', label: '— select —' }, ...paOptions]}
            />
          </Field>
          <Field label="Goal Title" required error={errors.title} full>
            <TextField value={values.title} onChange={(e) => set('title', e.target.value)} placeholder="₹50,000 AePS GTV — Aug 2026" />
          </Field>

          <div className="efd-form-sec">Type &amp; timing</div>
          <Field label="Goal Type" required full hint="Immutable after create — close and recreate instead of changing type.">
            <div style={{ display: 'flex', gap: 8 }}>
              {(['monthly_recurring', 'one_time'] as GoalType[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={isEdit}
                  className="efd-tag"
                  style={
                    values.goal_type === t
                      ? { borderColor: 'var(--efd-brand)', background: 'var(--efd-brand-soft)', color: 'var(--efd-brand-strong)' }
                      : undefined
                  }
                  onClick={() => set('goal_type', t)}
                >
                  {t === 'monthly_recurring' ? 'Monthly (recurring)' : 'One-time'}
                </button>
              ))}
            </div>
          </Field>
          {isMonthly ? (
            <>
              <Field label="Baseline Mode" required>
                <SelectField
                  value={values.baseline_mode ?? 'absolute'}
                  onChange={(e) => set('baseline_mode', e.target.value as BaselineMode)}
                  options={[
                    { value: 'absolute', label: 'Absolute target' },
                    { value: 'growth_pct', label: 'Growth-% over baseline' },
                  ]}
                />
              </Field>
              {values.baseline_mode === 'growth_pct' && (
                <Field label="Growth %" required error={errors.growth_pct}>
                  <NumberField value={values.growth_pct ?? ''} onChange={(e) => set('growth_pct', Number(e.target.value))} min={0.01} step={0.1} />
                </Field>
              )}
              <Field label="Period anchor day">
                <NumberField value={values.period_anchor_day ?? 1} onChange={(e) => set('period_anchor_day', Number(e.target.value))} min={1} max={28} />
              </Field>
              <Field label="Recurs until (optional)">
                <DateField value={values.recurs_until ?? ''} onChange={(e) => set('recurs_until', e.target.value)} />
              </Field>
            </>
          ) : (
            <Field label="Deadline" required error={errors.due_date}>
              <DateField value={values.due_date ?? ''} onChange={(e) => set('due_date', e.target.value)} />
            </Field>
          )}
          <Field label="Start Date" required>
            <DateField value={values.starts_on ?? ''} onChange={(e) => set('starts_on', e.target.value)} />
          </Field>
          <Field label="Priority">
            <SelectField value={values.priority ?? 'normal'} onChange={(e) => set('priority', e.target.value as Priority)} options={PRIORITY_OPTIONS} />
          </Field>

          <div className="efd-form-sec">Measurable dimensions</div>
          <Field label="Metric" required>
            <SelectField value={values.metric} onChange={(e) => set('metric', e.target.value as Metric)} options={METRIC_OPTIONS} />
          </Field>
          <Field label="Target" required error={errors.target_value}>
            <NumberField value={values.target_value} onChange={(e) => set('target_value', Number(e.target.value))} min={0.01} step={0.01} />
          </Field>
          <Field label="Unit" required>
            <SelectField value={values.unit} onChange={(e) => set('unit', e.target.value as Unit)} options={UNIT_OPTIONS} />
          </Field>
          <Field label="Direction">
            <SelectField value={values.direction ?? 'increase'} onChange={(e) => set('direction', e.target.value as Direction)} options={DIRECTION_OPTIONS} />
          </Field>
          <Field label="Baseline Value" hint="Starting point — e.g. last period's actual, for growth-framed goals.">
            <NumberField value={values.baseline_value ?? ''} onChange={(e) => set('baseline_value', e.target.value ? Number(e.target.value) : null)} min={0} />
          </Field>
          <Field label="Notes" full>
            <TextAreaField value={values.notes ?? ''} onChange={(e) => set('notes', e.target.value)} maxLength={2000} />
          </Field>
        </div>
      </form>
    </Drawer>
  );
}
