import React, { useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { Field, SelectField, SwitchField, TextField } from '../entities/components/FormField';
import { ApiRequestError } from '../entities/api/http';
import type { Cadence, ConditionOp, FieldTransform, FieldTransformParser, GoalType, Metric, ProductKind, SheetSync, SheetSyncCondition, SheetSyncInput, Unit } from './types';

const FIELD_TRANSFORM_PARSER_OPTIONS: Array<{ value: FieldTransformParser; label: string }> = [
  { value: 'inactivity_days_text', label: 'Text like "3 Days inactive" → number' },
  { value: 'passthrough', label: 'Alias a column to a clean field name' },
];
const OP_OPTIONS: Array<{ value: ConditionOp; label: string }> = [
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'eq', label: '=' },
  { value: 'neq', label: '≠' },
  { value: 'contains', label: 'contains' },
];
const CADENCE_OPTIONS: Array<{ value: Cadence; label: string }> = [
  { value: 'manual', label: 'Manual only (run on demand)' },
  { value: 'hourly', label: 'Every hour' },
  { value: 'daily', label: 'Daily, at a set time' },
];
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
  { value: 'inr', label: 'INR' },
  { value: 'count', label: 'Count' },
  { value: 'percent', label: 'Percent' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'days', label: 'Days' },
];
const GOAL_TYPE_OPTIONS: Array<{ value: GoalType; label: string }> = [
  { value: 'monthly_recurring', label: 'Monthly recurring' },
  { value: 'one_time', label: 'One-time' },
];
const PRODUCT_KIND_OPTIONS: Array<{ value: ProductKind; label: string }> = [
  { value: 'product', label: 'Product (sales)' },
  { value: 'activity', label: 'Activity (non-sales)' },
];

function toValues(initial?: SheetSync): SheetSyncInput {
  if (!initial) {
    return {
      name: '',
      enabled: true,
      data_source: { type: 'google_sheet', spreadsheetId: '', range: '', secretKey: '' },
      conditions: null,
      identity_field: '',
      full_name_field: '',
      phone_field: '',
      email_field: '',
      product_external_ref: '',
      product_name: '',
      product_kind: 'activity',
      metric: 'txn_count',
      unit: 'count',
      goal_type: 'monthly_recurring',
      period: 'monthly',
      target_value: 20,
      target_field: null,
      value_field: '',
      cadence: 'manual',
      time_of_day: null,
    };
  }
  return {
    name: initial.name,
    enabled: initial.enabled,
    data_source: initial.data_source,
    conditions: initial.conditions,
    identity_field: initial.identity_field,
    full_name_field: initial.full_name_field ?? '',
    phone_field: initial.phone_field ?? '',
    email_field: initial.email_field ?? '',
    product_external_ref: initial.product_external_ref,
    product_name: initial.product_name,
    product_kind: initial.product_kind,
    metric: initial.metric,
    unit: initial.unit,
    goal_type: initial.goal_type,
    period: initial.period,
    target_value: initial.target_value,
    target_field: initial.target_field,
    value_field: initial.value_field,
    cadence: initial.cadence,
    time_of_day: initial.time_of_day,
  };
}

export function SheetSyncForm({
  initial,
  businessId,
  businessName,
  onSubmit,
  onClose,
}: {
  initial?: SheetSync;
  businessId?: string;
  businessName?: string;
  onSubmit: (input: SheetSyncInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [values, setValues] = useState<SheetSyncInput>(toValues(initial));
  const [targetMode, setTargetMode] = useState<'fixed' | 'per_row'>(initial?.target_field ? 'per_row' : 'fixed');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const set = <K extends keyof SheetSyncInput>(key: K, value: SheetSyncInput[K]) => setValues((prev) => ({ ...prev, [key]: value }));
  const ds = values.data_source;
  const setDs = (patch: Partial<typeof ds>) => set('data_source', { ...ds, ...patch });

  const conditions = values.conditions ?? [];
  const setConditions = (next: SheetSyncCondition[]) => set('conditions', next.length ? next : null);
  const setCondition = (i: number, patch: Partial<SheetSyncCondition>) =>
    setConditions(conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  const addCondition = () => setConditions([...conditions, { field: '', op: 'eq', value: '' }]);
  const removeCondition = (i: number) => setConditions(conditions.filter((_, idx) => idx !== i));

  const fieldTransforms = ds.fieldTransforms ?? [];
  const setFieldTransform = (i: number, patch: Partial<FieldTransform>) =>
    setDs({ fieldTransforms: fieldTransforms.map((t, idx) => (idx === i ? { ...t, ...patch } : t)) });
  const addFieldTransform = () => setDs({ fieldTransforms: [...fieldTransforms, { sourceField: '', as: '', parser: 'passthrough' }] });
  const removeFieldTransform = (i: number) => setDs({ fieldTransforms: fieldTransforms.filter((_, idx) => idx !== i) });

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!values.name.trim()) next.name = 'Name is required.';
    if (!ds.spreadsheetId.trim()) next.spreadsheetId = 'Spreadsheet ID is required.';
    if (!ds.range.trim()) next.range = 'Range is required (e.g. Sheet1!A1:Z).';
    if (!ds.secretKey.trim()) next.secretKey = 'Saved credential key is required.';
    if (fieldTransforms.some((t) => !t.sourceField.trim() || !t.as.trim())) {
      next.fieldTransforms = 'Every field transform needs a source column and a name for the parsed value.';
    }
    if (!values.identity_field.trim()) next.identity_field = 'Identity field is required.';
    if (!values.product_external_ref.trim()) next.product_external_ref = 'Product reference is required.';
    if (!values.product_name.trim()) next.product_name = 'Product name is required.';
    if (!values.value_field.trim()) next.value_field = "Value field is required — the sheet column with today's reading.";
    if (targetMode === 'fixed') {
      if (!Number.isInteger(values.target_value) || (values.target_value as number) <= 0) next.target_value = 'Target must be a positive whole number.';
    } else if (!values.target_field?.trim()) {
      next.target_field = 'Target field is required — the sheet column with each row’s own target.';
    }
    if (conditions.some((c) => !c.field.trim())) next.conditions = 'Every condition needs a field name.';
    if (values.cadence === 'daily' && !values.time_of_day) next.time_of_day = 'Set a time (HH:MM) for daily runs.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setSaving(true);
    setFormError(null);
    try {
      const payload: SheetSyncInput = {
        ...values,
        business_id: businessId,
        full_name_field: values.full_name_field || null,
        phone_field: values.phone_field || null,
        email_field: values.email_field || null,
      };
      if (payload.cadence !== 'daily') payload.time_of_day = null;
      await onSubmit(payload);
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.fieldErrors?.length) {
        setFormError(err.fieldErrors.map((fe) => `${fe.field}: ${fe.reason}`).join('; '));
      } else {
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save Sheet Sync.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={isEdit ? 'Edit Sheet Sync' : 'New Sheet Sync'}
      context={businessName}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="sheet-sync-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create Sheet Sync'}
          </button>
        </>
      }
    >
      <form id="sheet-sync-form" onSubmit={handleSubmit} noValidate>
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          <div className="efd-form-sec efd-first">What runs</div>
          <Field label="Name" required error={errors.name} full>
            <TextField value={values.name} onChange={(e) => set('name', e.target.value)} placeholder="Daily CSP transaction sync" />
          </Field>
          <Field label="Enabled">
            <SwitchField checked={!!values.enabled} onChange={(checked) => set('enabled', checked)} label={values.enabled ? 'On' : 'Off'} />
          </Field>
          <Field label="Run schedule" required error={errors.time_of_day}>
            <SelectField value={values.cadence} onChange={(e) => set('cadence', e.target.value as Cadence)} options={CADENCE_OPTIONS} />
          </Field>
          {values.cadence === 'daily' && (
            <Field label="Time of day" required>
              <TextField value={values.time_of_day ?? ''} onChange={(e) => set('time_of_day', e.target.value)} placeholder="06:00" />
            </Field>
          )}

          <div className="efd-form-sec">Where the data comes from</div>
          <Field label="Spreadsheet ID" required error={errors.spreadsheetId}>
            <TextField value={ds.spreadsheetId} onChange={(e) => setDs({ spreadsheetId: e.target.value })} />
          </Field>
          <Field label="Range" required error={errors.range} hint="e.g. Calling Sheet!A1:Z">
            <TextField value={ds.range} onChange={(e) => setDs({ range: e.target.value })} />
          </Field>
          <Field label="Saved credential key" required error={errors.secretKey} hint="Set once under Settings → Data sources.">
            <TextField value={ds.secretKey} onChange={(e) => setDs({ secretKey: e.target.value })} />
          </Field>
          <div className="efd-full">
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Field transforms (optional)</div>
            <div className="efd-hint" style={{ marginBottom: 8 }}>
              Alias a column whose header changes month-to-month (e.g. "Total Txn Aug'26") to a stable field name, or parse
              text into a number.
            </div>
            {errors.fieldTransforms && <div className="efd-msg-err" style={{ marginBottom: 8 }}>{errors.fieldTransforms}</div>}
            {fieldTransforms.map((t, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <TextField
                  style={{ flex: 1 }}
                  value={t.sourceField}
                  onChange={(e) => setFieldTransform(i, { sourceField: e.target.value })}
                  placeholder="Source column header"
                />
                <TextField
                  style={{ flex: 1 }}
                  value={t.as}
                  onChange={(e) => setFieldTransform(i, { as: e.target.value })}
                  placeholder="Stable field name"
                />
                <SelectField
                  style={{ flex: 1 }}
                  value={t.parser}
                  onChange={(e) => setFieldTransform(i, { parser: e.target.value as FieldTransformParser })}
                  options={FIELD_TRANSFORM_PARSER_OPTIONS}
                />
                <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeFieldTransform(i)}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" className="efd-btn efd-sm" onClick={addFieldTransform}>
              + Field transform
            </button>
          </div>

          <div className="efd-form-sec">Pre-filter rows (optional, all must match)</div>
          <div className="efd-full">
            {errors.conditions && <div className="efd-msg-err" style={{ marginBottom: 8 }}>{errors.conditions}</div>}
            {conditions.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <TextField
                  style={{ flex: 2 }}
                  value={c.field}
                  onChange={(e) => setCondition(i, { field: e.target.value })}
                  placeholder="field, e.g. Terminal Status"
                />
                <SelectField style={{ flex: 1 }} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as ConditionOp })} options={OP_OPTIONS} />
                <TextField style={{ flex: 1 }} value={String(c.value)} onChange={(e) => setCondition(i, { value: e.target.value })} placeholder="value" />
                <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeCondition(i)}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" className="efd-btn efd-sm" onClick={addCondition}>
              + Condition
            </button>
          </div>

          <div className="efd-form-sec">Who this row represents (Micro-entrepreneur)</div>
          <Field label="Identity field" required error={errors.identity_field} hint="Sheet column that uniquely identifies each person, e.g. CSP Code.">
            <TextField value={values.identity_field} onChange={(e) => set('identity_field', e.target.value)} placeholder="CSP Code" />
          </Field>
          <Field label="Full name field" hint="Optional.">
            <TextField value={values.full_name_field ?? ''} onChange={(e) => set('full_name_field', e.target.value)} placeholder="CSP Name" />
          </Field>
          <Field label="Phone field" hint="Optional.">
            <TextField value={values.phone_field ?? ''} onChange={(e) => set('phone_field', e.target.value)} placeholder="CSP Mobile" />
          </Field>
          <Field label="Email field" hint="Optional.">
            <TextField value={values.email_field ?? ''} onChange={(e) => set('email_field', e.target.value)} placeholder="" />
          </Field>

          <div className="efd-form-sec">What to track (Product/Activity + Goal)</div>
          <Field label="Product reference" required error={errors.product_external_ref} hint="A stable internal key — never changes across runs.">
            <TextField value={values.product_external_ref} onChange={(e) => set('product_external_ref', e.target.value)} placeholder="monthly-txn" />
          </Field>
          <Field label="Product name" required error={errors.product_name}>
            <TextField value={values.product_name} onChange={(e) => set('product_name', e.target.value)} placeholder="Monthly Transactions" />
          </Field>
          <Field label="Kind" required hint="Whether this shows up under Entities → Products or Entities → Activities.">
            <SelectField value={values.product_kind ?? 'activity'} onChange={(e) => set('product_kind', e.target.value as ProductKind)} options={PRODUCT_KIND_OPTIONS} />
          </Field>
          <Field label="Metric" required>
            <SelectField value={values.metric} onChange={(e) => set('metric', e.target.value as Metric)} options={METRIC_OPTIONS} />
          </Field>
          <Field label="Unit" required>
            <SelectField value={values.unit} onChange={(e) => set('unit', e.target.value as Unit)} options={UNIT_OPTIONS} />
          </Field>
          <Field label="Goal type" required>
            <SelectField value={values.goal_type ?? 'monthly_recurring'} onChange={(e) => set('goal_type', e.target.value as GoalType)} options={GOAL_TYPE_OPTIONS} />
          </Field>
          <Field label="Target" required>
            <SelectField
              value={targetMode}
              onChange={(e) => {
                const mode = e.target.value as 'fixed' | 'per_row';
                setTargetMode(mode);
                if (mode === 'fixed') set('target_field', null);
                else set('target_value', null);
              }}
              options={[
                { value: 'fixed', label: 'One fixed number for everyone' },
                { value: 'per_row', label: "Read each row's own target from the sheet" },
              ]}
            />
          </Field>
          {targetMode === 'fixed' ? (
            <Field label="Target value" required error={errors.target_value} hint="e.g. 20 transactions/month.">
              <TextField
                value={String(values.target_value ?? '')}
                onChange={(e) => set('target_value', Number(e.target.value) || 0)}
                placeholder="20"
              />
            </Field>
          ) : (
            <Field
              label="Target field"
              required
              error={errors.target_field}
              hint="Sheet column with each row's own target, e.g. Aug'26 Target."
            >
              <TextField value={values.target_field ?? ''} onChange={(e) => set('target_field', e.target.value)} placeholder="Aug'26 Target" />
            </Field>
          )}
          <Field label="Value field" required error={errors.value_field} hint="Sheet column with today's absolute reading for this metric.">
            <TextField value={values.value_field} onChange={(e) => set('value_field', e.target.value)} placeholder="Total Txn" />
          </Field>
        </div>
      </form>
    </Drawer>
  );
}
