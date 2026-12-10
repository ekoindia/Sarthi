import React, { useState } from 'react';
import { Drawer } from '../components/Drawer';
import { Field, SelectField, SwitchField, TextField } from '../components/FormField';
import { ApiRequestError } from '../api/http';
import type { Channel, MEStatus, MicroEntrepreneur, MicroEntrepreneurInput } from '../types';

const STATUS_OPTIONS: Array<{ value: MEStatus; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'suspended', label: 'Suspended' },
];

const CHANNEL_OPTIONS: Array<{ value: Channel; label: string }> = [
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'call', label: 'Call' },
];

// Optional fields whose empty form value means "not set" rather than the empty string.
// `external_ref` / `full_name` / `status` are required and never nulled here.
const NULLABLE_TEXT_FIELDS = [
  'phone_e164',
  'email',
  'preferred_language',
  'tenure_start',
  'geo_state',
  'geo_city',
  'tier',
  'latest_achievement_summary',
  'latest_achievement_at',
  'awards',
] as const;

function blankToNull(values: MicroEntrepreneurInput): MicroEntrepreneurInput {
  const out: MicroEntrepreneurInput = { ...values };
  for (const key of NULLABLE_TEXT_FIELDS) {
    const v = out[key];
    if (typeof v === 'string' && v.trim() === '') out[key] = null;
  }
  return out;
}

function isE164(phone: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(phone);
}
function isEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function MicroEntrepreneurForm({
  initial,
  businessName,
  onSubmit,
  onClose,
}: {
  initial?: MicroEntrepreneur;
  businessName?: string;
  onSubmit: (input: MicroEntrepreneurInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [values, setValues] = useState<MicroEntrepreneurInput>({
    external_ref: initial?.external_ref ?? '',
    full_name: initial?.full_name ?? '',
    phone_e164: initial?.phone_e164 ?? '',
    email: initial?.email ?? '',
    sms_opt_in: initial?.sms_opt_in ?? false,
    whatsapp_opt_in: initial?.whatsapp_opt_in ?? false,
    email_opt_in: initial?.email_opt_in ?? false,
    call_opt_in: initial?.call_opt_in ?? false,
    preferred_channel: initial?.preferred_channel ?? undefined,
    preferred_language: initial?.preferred_language ?? '',
    tenure_start: initial?.tenure_start ?? '',
    geo_state: initial?.geo_state ?? '',
    geo_city: initial?.geo_city ?? '',
    tier: initial?.tier ?? '',
    latest_achievement_summary: initial?.latest_achievement_summary ?? '',
    latest_achievement_at: initial?.latest_achievement_at ?? '',
    awards: initial?.awards ?? '',
    status: initial?.status ?? 'active',
    tags: initial?.tags ?? [],
  });
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(', '));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const set = <K extends keyof MicroEntrepreneurInput>(key: K, value: MicroEntrepreneurInput[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (values.external_ref.trim().length < 1) next.external_ref = 'Micro-entrepreneur Code is required.';
    if (values.full_name.trim().length < 2 || values.full_name.length > 120) {
      next.full_name = 'Full Name must be 2–120 characters.';
    }
    const needsPhone = values.sms_opt_in || values.whatsapp_opt_in || values.call_opt_in;
    if (needsPhone && !isE164(values.phone_e164 ?? '')) {
      next.phone_e164 = 'A valid E.164 phone number is required when SMS/WhatsApp/Call consent is on.';
    } else if (values.phone_e164 && !isE164(values.phone_e164)) {
      next.phone_e164 = 'Must be E.164 format, e.g. +919812345678.';
    }
    if (values.email_opt_in && !isEmail(values.email ?? '')) {
      next.email = 'A valid email is required when Email consent is on.';
    } else if (values.email && !isEmail(values.email)) {
      next.email = 'Enter a valid email address.';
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
      const tags = tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      // A cleared optional field must go over the wire as `null` (JSON Merge Patch "unset"),
      // never as ''. The server's parsers reject '' — e.g. tenure_start returns
      // "must be an ISO date YYYY-MM-DD, got ''" — so leaving a blank date or tier untouched
      // made the whole save 422 with an error pinned to a field the operator never filled in.
      await onSubmit({ ...blankToNull(values), tags });
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.fieldErrors?.length) {
        const next: Record<string, string> = {};
        for (const fe of err.fieldErrors) next[fe.field] = fe.reason;
        setErrors(next);
      } else {
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save Micro-entrepreneur.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={isEdit ? 'Edit Micro-entrepreneur' : 'New Micro-entrepreneur'}
      context={businessName}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="me-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create'}
          </button>
        </>
      }
    >
      <form id="me-form" onSubmit={handleSubmit}>
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          <div className="efd-form-sec efd-first">Identity</div>
          <Field label="Micro-entrepreneur Code" required error={errors.external_ref}>
            <TextField value={values.external_ref} disabled={isEdit} onChange={(e) => set('external_ref', e.target.value)} />
          </Field>
          <Field label="Full Name" required error={errors.full_name}>
            <TextField value={values.full_name} onChange={(e) => set('full_name', e.target.value)} />
          </Field>
          <Field label="Status" required>
            <SelectField value={values.status} onChange={(e) => set('status', e.target.value as MEStatus)} options={STATUS_OPTIONS} />
          </Field>
          <Field label="Preferred Language">
            <TextField value={values.preferred_language ?? ''} onChange={(e) => set('preferred_language', e.target.value)} placeholder="hi-IN" />
          </Field>

          <div className="efd-form-sec">Contact &amp; channel consent</div>
          <Field label="Phone Number" error={errors.phone_e164} hint="E.164 format, e.g. +919812345678">
            <TextField value={values.phone_e164 ?? ''} onChange={(e) => set('phone_e164', e.target.value)} placeholder="+91…" />
          </Field>
          <Field label="Email" error={errors.email}>
            <TextField type="email" value={values.email ?? ''} onChange={(e) => set('email', e.target.value)} />
          </Field>
          <Field label="Preferred Channel">
            <SelectField
              value={values.preferred_channel ?? ''}
              onChange={(e) => set('preferred_channel', (e.target.value || undefined) as Channel | undefined)}
              options={[{ value: '', label: '— none —' }, ...CHANNEL_OPTIONS]}
            />
          </Field>
          <div className="efd-full" style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 16 }}>
            <SwitchField checked={!!values.sms_opt_in} onChange={(v) => set('sms_opt_in', v)} label="SMS consent" />
            <SwitchField checked={!!values.whatsapp_opt_in} onChange={(v) => set('whatsapp_opt_in', v)} label="WhatsApp consent" />
            <SwitchField checked={!!values.email_opt_in} onChange={(v) => set('email_opt_in', v)} label="Email consent" />
            <SwitchField checked={!!values.call_opt_in} onChange={(v) => set('call_opt_in', v)} label="Call consent" />
          </div>

          <div className="efd-form-sec">Segmentation</div>
          <Field label="Tenure start">
            <TextField type="date" value={values.tenure_start ?? ''} onChange={(e) => set('tenure_start', e.target.value)} />
          </Field>
          <Field label="Tier / Segment">
            <TextField value={values.tier ?? ''} onChange={(e) => set('tier', e.target.value)} placeholder="Gold / Silver / Bronze" />
          </Field>
          <Field label="Region / State">
            <TextField value={values.geo_state ?? ''} onChange={(e) => set('geo_state', e.target.value)} />
          </Field>
          <Field label="City">
            <TextField value={values.geo_city ?? ''} onChange={(e) => set('geo_city', e.target.value)} />
          </Field>
          <Field label="Tags" full hint="Comma-separated free-form labels used for dashboard segmentation.">
            <TextField value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="kyc-pending, priority" />
          </Field>

          {/* Background the agent plans on. These are the only context fields that cannot be
              derived from activity — the planner reads them for the `achievement_state`
              completeness field and the 🏆 evidence chip it cites in a nudge's "Why". */}
          <div className="efd-form-sec">Background context (used by the agent)</div>
          <Field
            label="Achievement / standing"
            full
            hint="What this partner is known for. Enter “None yet” if there is nothing — that still counts as recorded context, and the agent will not invent one."
          >
            <TextField
              value={values.latest_achievement_summary ?? ''}
              onChange={(e) => set('latest_achievement_summary', e.target.value)}
              placeholder="Top 10% AePS agent, Q1 2026 — or “None yet”"
            />
          </Field>
          <Field label="Achieved on">
            <TextField
              type="date"
              value={values.latest_achievement_at ?? ''}
              onChange={(e) => set('latest_achievement_at', e.target.value)}
            />
          </Field>
          <Field label="Awards" hint="Cited verbatim when present.">
            <TextField
              value={values.awards ?? ''}
              onChange={(e) => set('awards', e.target.value)}
              placeholder="Gold Star 2026"
            />
          </Field>
        </div>
      </form>
    </Drawer>
  );
}
