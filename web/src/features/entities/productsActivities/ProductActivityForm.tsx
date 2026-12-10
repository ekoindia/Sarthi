import React, { useState } from 'react';
import { Drawer } from '../components/Drawer';
import { Field, SelectField, SwitchField, TextAreaField, TextField } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import type { Metric, ProductActivity, ProductActivityInput, ProductKind, Unit } from '../types';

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

export function ProductActivityForm({
  initial,
  businessName,
  defaultKind,
  onSubmit,
  onClose,
}: {
  initial?: ProductActivity;
  businessName?: string;
  /** Locks `kind` to this value and hides the Type picker — set when the form
   * is opened from a kind-specific tab (Products or Activities) so there's
   * nothing to choose. */
  defaultKind?: ProductKind;
  onSubmit: (input: ProductActivityInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [values, setValues] = useState<ProductActivityInput>({
    external_ref: initial?.external_ref ?? '',
    name: initial?.name ?? '',
    kind: initial?.kind ?? defaultKind ?? 'product',
    default_metric: initial?.default_metric ?? 'txn_value',
    default_unit: initial?.default_unit ?? 'inr',
    unit_of_sale: initial?.unit_of_sale ?? '',
    description: initial?.description ?? '',
    is_active: initial?.is_active ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const set = <K extends keyof ProductActivityInput>(key: K, value: ProductActivityInput[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!values.external_ref.trim()) next.external_ref = 'Code is required.';
    if (values.name.trim().length < 2 || values.name.length > 120) next.name = 'Name must be 2–120 characters.';
    if (values.kind === 'product' && !values.unit_of_sale?.trim()) {
      next.unit_of_sale = 'Unit of Sale is required for a Product.';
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
      await onSubmit(values);
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.fieldErrors?.length) {
        const next: Record<string, string> = {};
        for (const fe of err.fieldErrors) next[fe.field] = fe.reason;
        setErrors(next);
      } else {
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={isEdit ? 'Edit Product / Activity' : 'New Product / Activity'}
      context={businessName}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="pa-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create'}
          </button>
        </>
      }
    >
      <form id="pa-form" onSubmit={handleSubmit}>
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          {!(!isEdit && defaultKind) && (
            <Field label="Type" required full hint="Immutable after create — changing type would invalidate goal semantics.">
              <div style={{ display: 'flex', gap: 8 }}>
                {(['product', 'activity'] as ProductKind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    disabled={isEdit}
                    className="efd-tag"
                    style={
                      values.kind === k
                        ? { borderColor: 'var(--efd-brand)', background: 'var(--efd-brand-soft)', color: 'var(--efd-brand-strong)' }
                        : undefined
                    }
                    onClick={() => set('kind', k)}
                  >
                    {k === 'product' ? 'Product (sales)' : 'Activity (non-sales)'}
                  </button>
                ))}
              </div>
            </Field>
          )}
          <Field label="Code" required error={errors.external_ref}>
            <TextField value={values.external_ref} disabled={isEdit} onChange={(e) => set('external_ref', e.target.value)} />
          </Field>
          <Field label="Name" required error={errors.name}>
            <TextField value={values.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Default Metric" required>
            <SelectField value={values.default_metric} onChange={(e) => set('default_metric', e.target.value as Metric)} options={METRIC_OPTIONS} />
          </Field>
          <Field label="Default Unit" required>
            <SelectField value={values.default_unit} onChange={(e) => set('default_unit', e.target.value as Unit)} options={UNIT_OPTIONS} />
          </Field>
          {values.kind === 'product' && (
            <Field label="Unit of Sale" required error={errors.unit_of_sale}>
              <TextField value={values.unit_of_sale ?? ''} onChange={(e) => set('unit_of_sale', e.target.value)} placeholder="₹ / policy / unit" />
            </Field>
          )}
          <Field label="Status">
            <SwitchField checked={!!values.is_active} onChange={(v) => set('is_active', v)} label={values.is_active ? 'Active' : 'Inactive'} />
          </Field>
          <Field label="Description" full>
            <TextAreaField value={values.description ?? ''} onChange={(e) => set('description', e.target.value)} maxLength={2000} />
          </Field>
        </div>
      </form>
    </Drawer>
  );
}
