import React, { useState } from 'react';
import { Drawer } from '../components/Drawer';
import { Field, NumberField, SelectField, TextAreaField, TextField, ChipMultiSelect } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import type { Business, BusinessInput, BusinessStatus, Channel } from '../types';

const CHANNEL_OPTIONS: Array<{ value: Channel; label: string }> = [
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'call', label: 'Call' },
];

const STATUS_OPTIONS: Array<{ value: BusinessStatus; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'archived', label: 'Archived' },
];

export function BusinessForm({
  initial,
  onSubmit,
  onClose,
}: {
  initial?: Business;
  onSubmit: (input: BusinessInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [values, setValues] = useState<BusinessInput>({
    external_ref: initial?.external_ref ?? '',
    name: initial?.name ?? '',
    status: initial?.status ?? 'active',
    default_currency: initial?.default_currency ?? 'INR',
    default_timezone: initial?.default_timezone ?? 'Asia/Kolkata',
    default_locale: initial?.default_locale ?? 'en-IN',
    contact_email: initial?.contact_email ?? '',
    notes: initial?.notes ?? '',
    nudge_frequency_cap: initial?.nudge_frequency_cap ?? null,
    default_channels_allowed: initial?.default_channels_allowed ?? ['sms', 'whatsapp'],
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const set = <K extends keyof BusinessInput>(key: K, value: BusinessInput[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(values.external_ref)) {
      next.external_ref = 'Business Code must be 3–32 alphanumeric/hyphen/underscore characters.';
    }
    if (values.name.trim().length < 2 || values.name.length > 120) {
      next.name = 'Business Name must be 2–120 characters.';
    }
    if (!values.default_channels_allowed.length) {
      next.default_channels_allowed = 'Select at least one allowed channel.';
    }
    if (
      values.nudge_frequency_cap !== null &&
      values.nudge_frequency_cap !== undefined &&
      (values.nudge_frequency_cap < 1 || values.nudge_frequency_cap > 20)
    ) {
      next.nudge_frequency_cap = 'Must be between 1 and 20.';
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
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save Business.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={isEdit ? 'Edit Business' : 'New Business'}
      context={isEdit ? initial!.external_ref : 'Platform Operator only'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="business-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create Business'}
          </button>
        </>
      }
    >
      <form id="business-form" onSubmit={handleSubmit}>
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          <Field label="Business Code" required error={errors.external_ref} full={!isEdit}>
            <TextField
              value={values.external_ref}
              disabled={isEdit}
              onChange={(e) => set('external_ref', e.target.value.toUpperCase())}
              placeholder="e.g. TRADING"
            />
          </Field>
          <Field label="Business Name" required error={errors.name} full>
            <TextField value={values.name} onChange={(e) => set('name', e.target.value)} placeholder="Eko Trading" />
          </Field>
          <Field label="Status" required>
            <SelectField
              value={values.status}
              onChange={(e) => set('status', e.target.value as BusinessStatus)}
              options={STATUS_OPTIONS}
            />
          </Field>
          <Field label="Timezone" required>
            <TextField
              value={values.default_timezone}
              onChange={(e) => set('default_timezone', e.target.value)}
              placeholder="Asia/Kolkata"
            />
          </Field>
          <Field label="Default Currency">
            <TextField
              value={values.default_currency}
              onChange={(e) => set('default_currency', e.target.value.toUpperCase())}
              maxLength={3}
            />
          </Field>
          <Field label="Default Locale">
            <TextField value={values.default_locale ?? ''} onChange={(e) => set('default_locale', e.target.value)} />
          </Field>
          <Field
            label="Default Channels Allowed"
            required
            error={errors.default_channels_allowed}
            full
            hint="Sets the ceiling of channels agents may choose from for this business's partners."
          >
            <ChipMultiSelect
              options={CHANNEL_OPTIONS}
              value={values.default_channels_allowed}
              onChange={(v) => set('default_channels_allowed', v as Channel[])}
            />
          </Field>
          <Field label="Nudge Frequency Cap" error={errors.nudge_frequency_cap} hint="Nudges per partner per rolling 7 days; falls back to platform default.">
            <NumberField
              value={values.nudge_frequency_cap ?? ''}
              onChange={(e) => set('nudge_frequency_cap', e.target.value ? Number(e.target.value) : null)}
              min={1}
              max={20}
            />
          </Field>
          <Field label="Contact Email">
            <TextField
              type="email"
              value={values.contact_email ?? ''}
              onChange={(e) => set('contact_email', e.target.value)}
            />
          </Field>
          <Field label="Notes / Description" full>
            <TextAreaField
              value={values.notes ?? ''}
              onChange={(e) => set('notes', e.target.value)}
              maxLength={2000}
            />
          </Field>
        </div>
      </form>
    </Drawer>
  );
}
