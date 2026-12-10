import React, { useEffect, useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { Field, SelectField, SwitchField, TextAreaField, TextField } from '../entities/components/FormField';
import { ApiRequestError } from '../entities/api/http';
import { listWhatsAppTemplates } from './api/whatsappTemplates';
import type {
  Cadence,
  Channel,
  ConditionOp,
  DataSourceType,
  FieldTransform,
  FieldTransformParser,
  InternalEntity,
  Job,
  JobCondition,
  JobGuardrails,
  JobInput,
  JobRecipient,
  WhatsAppTemplate,
} from './types';

const FIELD_TRANSFORM_PARSER_OPTIONS: Array<{ value: FieldTransformParser; label: string }> = [
  { value: 'inactivity_days_text', label: 'Text like "3 Days inactive" → number' },
  { value: 'passthrough', label: 'Alias a column to a clean field name' },
];

const DATA_SOURCE_OPTIONS: Array<{ value: DataSourceType; label: string }> = [
  { value: 'internal', label: 'This app’s own data' },
  { value: 'google_sheet', label: 'Google Sheet' },
];
const INTERNAL_ENTITY_OPTIONS: Array<{ value: InternalEntity; label: string }> = [
  { value: 'goal', label: 'Goals (adds days_inactive)' },
  { value: 'micro_entrepreneur', label: 'Micro-entrepreneurs' },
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
const CHANNEL_OPTIONS: Array<{ value: Channel; label: string }> = [
  { value: 'email', label: 'Email' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'sms', label: 'SMS' },
];
const CADENCE_OPTIONS: Array<{ value: Cadence; label: string }> = [
  { value: 'manual', label: 'Manual only (run on demand)' },
  { value: 'hourly', label: 'Every hour' },
  { value: 'daily', label: 'Daily, at a set time' },
];

// `draft` (an AI-drafted JobInput, from "Describe with AI") and `initial` (an
// existing persisted Job, from "Edit") are mutually exclusive — only one is
// ever passed. `draft` wins if somehow both were given.
function toValues(initial?: Job, draft?: JobInput): JobInput {
  if (draft) {
    return {
      name: draft.name,
      enabled: draft.enabled ?? true,
      data_source: draft.data_source,
      conditions: draft.conditions,
      recipients: draft.recipients,
      cadence: draft.cadence,
      time_of_day: draft.time_of_day ?? null,
      guardrails: draft.guardrails ?? null,
    };
  }
  if (!initial) {
    return {
      name: '',
      enabled: true,
      data_source: { type: 'internal', entity: 'goal' },
      conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
      recipients: [{ label: 'Recipient', channels: [{ type: 'email', field: '', template: '' }] }],
      cadence: 'manual',
      time_of_day: null,
      guardrails: null,
    };
  }
  return {
    name: initial.name,
    enabled: initial.enabled,
    data_source: initial.data_source,
    conditions: initial.conditions,
    recipients: initial.recipients,
    cadence: initial.cadence,
    time_of_day: initial.time_of_day,
    guardrails: initial.guardrails,
  };
}

export function JobForm({
  initial,
  draft,
  draftFieldErrors,
  businessId,
  businessName,
  onSubmit,
  onClose,
}: {
  initial?: Job;
  draft?: JobInput;
  draftFieldErrors?: Array<{ field: string; reason: string }>;
  businessId?: string;
  businessName?: string;
  onSubmit: (input: JobInput) => Promise<void>;
  onClose: () => void;
}) {
  const isEdit = !!initial;
  const [values, setValues] = useState<JobInput>(toValues(initial, draft));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // WhatsApp template picker (see TemplatesPanel.tsx) — purely an authoring
  // aid over the same channel.template string; keyed by "ri-ci" so each
  // channel slot remembers its own selection independently. Not persisted —
  // editing an existing Job re-opens in "Custom" mode showing the raw string.
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [templateMode, setTemplateMode] = useState<Record<string, string>>({});
  const [templateVars, setTemplateVars] = useState<Record<string, string[]>>({});

  useEffect(() => {
    listWhatsAppTemplates({ business_id: businessId })
      .then((res) => setTemplates(res.data))
      .catch(() => setTemplates([]));
  }, [businessId]);

  const channelKey = (ri: number, ci: number) => `${ri}-${ci}`;

  const applyTemplateSelection = (ri: number, ci: number, templateId: string) => {
    const key = channelKey(ri, ci);
    setTemplateMode((prev) => ({ ...prev, [key]: templateId }));
    if (templateId === 'custom') return;
    const tmpl = templates.find((t) => t.id === templateId);
    if (!tmpl) return;
    const vars = tmpl.variables.map(() => '');
    setTemplateVars((prev) => ({ ...prev, [key]: vars }));
    setChannel(ri, ci, { template: `${tmpl.template_id}~${vars.map((v) => `{{${v}}}`).join('~')}` });
  };

  const setTemplateVar = (ri: number, ci: number, varIndex: number, fieldName: string) => {
    const key = channelKey(ri, ci);
    const tmpl = templates.find((t) => t.id === templateMode[key]);
    if (!tmpl) return;
    const vars = (templateVars[key] ?? tmpl.variables.map(() => '')).map((v, idx) => (idx === varIndex ? fieldName : v));
    setTemplateVars((prev) => ({ ...prev, [key]: vars }));
    setChannel(ri, ci, { template: `${tmpl.template_id}~${vars.map((v) => `{{${v}}}`).join('~')}` });
  };

  const set = <K extends keyof JobInput>(key: K, value: JobInput[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const setCondition = (i: number, patch: Partial<JobCondition>) =>
    setValues((prev) => ({
      ...prev,
      conditions: prev.conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)),
    }));
  const addCondition = () =>
    setValues((prev) => ({ ...prev, conditions: [...prev.conditions, { field: '', op: 'gt', value: 0 }] }));
  const removeCondition = (i: number) =>
    setValues((prev) => ({ ...prev, conditions: prev.conditions.filter((_, idx) => idx !== i) }));

  const setRecipient = (i: number, patch: Partial<JobRecipient>) =>
    setValues((prev) => ({
      ...prev,
      recipients: prev.recipients.map((r, idx) => (idx === i ? { ...r, ...patch } : r)),
    }));
  const addRecipient = () =>
    setValues((prev) => ({
      ...prev,
      recipients: [...prev.recipients, { label: '', channels: [{ type: 'email', field: '', template: '' }] }],
    }));
  const removeRecipient = (i: number) =>
    setValues((prev) => ({ ...prev, recipients: prev.recipients.filter((_, idx) => idx !== i) }));

  const setChannel = (ri: number, ci: number, patch: Partial<JobRecipient['channels'][number]>) =>
    setValues((prev) => ({
      ...prev,
      recipients: prev.recipients.map((r, idx) =>
        idx === ri ? { ...r, channels: r.channels.map((c, cidx) => (cidx === ci ? { ...c, ...patch } : c)) } : r,
      ),
    }));
  const addChannel = (ri: number) =>
    setValues((prev) => ({
      ...prev,
      recipients: prev.recipients.map((r, idx) =>
        idx === ri ? { ...r, channels: [...r.channels, { type: 'email', field: '', template: '' }] } : r,
      ),
    }));
  const removeChannel = (ri: number, ci: number) =>
    setValues((prev) => ({
      ...prev,
      recipients: prev.recipients.map((r, idx) =>
        idx === ri ? { ...r, channels: r.channels.filter((_, cidx) => cidx !== ci) } : r,
      ),
    }));

  const setFieldTransform = (i: number, patch: Partial<FieldTransform>) => {
    if (values.data_source.type !== 'google_sheet') return;
    const current = values.data_source.fieldTransforms ?? [];
    set('data_source', { ...values.data_source, fieldTransforms: current.map((t, idx) => (idx === i ? { ...t, ...patch } : t)) });
  };
  const addFieldTransform = () => {
    if (values.data_source.type !== 'google_sheet') return;
    const current = values.data_source.fieldTransforms ?? [];
    set('data_source', { ...values.data_source, fieldTransforms: [...current, { sourceField: '', as: '', parser: 'inactivity_days_text' }] });
  };
  const removeFieldTransform = (i: number) => {
    if (values.data_source.type !== 'google_sheet') return;
    const current = values.data_source.fieldTransforms ?? [];
    set('data_source', { ...values.data_source, fieldTransforms: current.filter((_, idx) => idx !== i) });
  };

  const guardrailsOn = !!values.guardrails;
  const setGuardrails = (patch: Partial<JobGuardrails>) =>
    setValues((prev) => ({ ...prev, guardrails: prev.guardrails ? { ...prev.guardrails, ...patch } : { identityField: '', ...patch } }));

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!values.name.trim()) next.name = 'Name is required.';
    if (values.data_source.type === 'google_sheet') {
      if (!values.data_source.spreadsheetId.trim()) next.spreadsheetId = 'Spreadsheet ID is required.';
      if (!values.data_source.range.trim()) next.range = 'Range is required (e.g. Sheet1!A1:F).';
      if (!values.data_source.secretKey.trim()) next.secretKey = 'Secret key is required.';
      if ((values.data_source.fieldTransforms ?? []).some((t) => !t.sourceField.trim() || !t.as.trim())) {
        next.fieldTransforms = 'Every field transform needs a source column and a name for the parsed value.';
      }
    }
    if (values.conditions.length === 0) next.conditions = 'Add at least one condition.';
    if (values.conditions.some((c) => !c.field.trim())) next.conditions = 'Every condition needs a field name.';
    if (values.recipients.length === 0) next.recipients = 'Add at least one recipient.';
    if (
      values.recipients.some(
        (r) => !r.label.trim() || r.channels.length === 0 || r.channels.some((c) => !c.field.trim() || !c.template.trim()),
      )
    ) {
      next.recipients = 'Every recipient needs a label, and every channel needs a field and a message template.';
    }
    if (values.cadence === 'daily' && !values.time_of_day) next.time_of_day = 'Set a time (HH:MM) for daily runs.';
    if (guardrailsOn && !values.guardrails?.identityField.trim()) {
      next.identityField = 'Required when guardrails are on — the field that uniquely identifies each recipient.';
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
      const payload: JobInput = { ...values, business_id: businessId };
      if (payload.cadence !== 'daily') payload.time_of_day = null;
      await onSubmit(payload);
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.fieldErrors?.length) {
        setFormError(err.fieldErrors.map((fe) => `${fe.field}: ${fe.reason}`).join('; '));
      } else {
        setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save Job.');
      }
    } finally {
      setSaving(false);
    }
  };

  const ds = values.data_source;

  return (
    <Drawer
      title={isEdit ? 'Edit Job' : draft ? 'New Job — drafted from your description' : 'New Job'}
      context={businessName}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="job-form" className="efd-btn efd-primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create Job'}
          </button>
        </>
      }
    >
      <form id="job-form" onSubmit={handleSubmit} noValidate>
        {draft && (
          <div className="efd-hint" style={{ marginBottom: 12 }}>
            Drafted from your description — review every field below before creating.
            {draftFieldErrors && draftFieldErrors.length > 0 && (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--efd-failed-fg)' }}>
                {draftFieldErrors.map((fe, i) => (
                  <li key={i}>
                    {fe.field}: {fe.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {formError && (
          <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
            {formError}
          </div>
        )}
        <div className="efd-form-grid">
          <div className="efd-form-sec efd-first">What runs</div>
          <Field label="Name" required error={errors.name} full>
            <TextField value={values.name} onChange={(e) => set('name', e.target.value)} placeholder="Inactivity nudge" />
          </Field>
          <Field label="Enabled">
            <SwitchField checked={!!values.enabled} onChange={(checked) => set('enabled', checked)} label={values.enabled ? 'On' : 'Off'} />
          </Field>
          <Field label="Run schedule" required error={errors.time_of_day}>
            <SelectField value={values.cadence} onChange={(e) => set('cadence', e.target.value as Cadence)} options={CADENCE_OPTIONS} />
          </Field>
          {values.cadence === 'daily' && (
            <Field label="Time of day" required>
              <TextField
                value={values.time_of_day ?? ''}
                onChange={(e) => set('time_of_day', e.target.value)}
                placeholder="09:00"
              />
            </Field>
          )}

          <div className="efd-form-sec">Where the data comes from</div>
          <Field label="Data source" required>
            <SelectField
              value={ds.type}
              onChange={(e) => {
                const type = e.target.value as DataSourceType;
                set(
                  'data_source',
                  type === 'internal'
                    ? { type: 'internal', entity: 'goal' }
                    : { type: 'google_sheet', spreadsheetId: '', range: '', secretKey: '' },
                );
              }}
              options={DATA_SOURCE_OPTIONS}
            />
          </Field>
          {ds.type === 'internal' ? (
            <Field label="Entity" required>
              <SelectField
                value={ds.entity}
                onChange={(e) => set('data_source', { type: 'internal', entity: e.target.value as InternalEntity })}
                options={INTERNAL_ENTITY_OPTIONS}
              />
            </Field>
          ) : (
            <>
              <Field label="Spreadsheet ID" required error={errors.spreadsheetId}>
                <TextField value={ds.spreadsheetId} onChange={(e) => set('data_source', { ...ds, spreadsheetId: e.target.value })} />
              </Field>
              <Field label="Range" required error={errors.range} hint="e.g. Sheet1!A1:F">
                <TextField value={ds.range} onChange={(e) => set('data_source', { ...ds, range: e.target.value })} />
              </Field>
              <Field label="Saved credential key" required error={errors.secretKey} hint="Set once under Settings → Channels.">
                <TextField value={ds.secretKey} onChange={(e) => set('data_source', { ...ds, secretKey: e.target.value })} />
              </Field>
              <div className="efd-full">
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Field transforms (optional)</div>
                <div className="efd-hint" style={{ marginBottom: 8 }}>
                  For a column that holds text instead of a plain value — e.g. "3 Days inactive" — parse it into a number
                  conditions can compare.
                </div>
                {errors.fieldTransforms && <div className="efd-msg-err" style={{ marginBottom: 8 }}>{errors.fieldTransforms}</div>}
                {(ds.fieldTransforms ?? []).map((t, i) => (
                  <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <TextField
                      style={{ flex: 1 }}
                      value={t.sourceField}
                      onChange={(e) => setFieldTransform(i, { sourceField: e.target.value })}
                      placeholder="Source column header, e.g. Inactivity Days"
                    />
                    <TextField
                      style={{ flex: 1 }}
                      value={t.as}
                      onChange={(e) => setFieldTransform(i, { as: e.target.value })}
                      placeholder="Name for the parsed value, e.g. inactivityDays"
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
            </>
          )}

          <div className="efd-form-sec">When to act — conditions (all must match)</div>
          <div className="efd-full">
            {errors.conditions && <div className="efd-msg-err" style={{ marginBottom: 8 }}>{errors.conditions}</div>}
            {values.conditions.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <TextField
                  style={{ flex: 2 }}
                  value={c.field}
                  onChange={(e) => setCondition(i, { field: e.target.value })}
                  placeholder="field, e.g. days_inactive"
                />
                <SelectField style={{ flex: 1 }} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as ConditionOp })} options={OP_OPTIONS} />
                <TextField
                  style={{ flex: 1 }}
                  value={String(c.value)}
                  onChange={(e) => setCondition(i, { value: e.target.value })}
                  placeholder="value"
                />
                <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeCondition(i)}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" className="efd-btn efd-sm" onClick={addCondition}>
              + Condition
            </button>
          </div>

          <div className="efd-form-sec">Who to message, and how</div>
          <div className="efd-full">
            {errors.recipients && <div className="efd-msg-err" style={{ marginBottom: 8 }}>{errors.recipients}</div>}
            {values.recipients.map((r, ri) => (
              <div key={ri} style={{ border: '1px solid var(--efd-line)', borderRadius: 8, padding: 12, marginBottom: 10 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <TextField
                    style={{ flex: 1 }}
                    value={r.label}
                    onChange={(e) => setRecipient(ri, { label: e.target.value })}
                    placeholder="Recipient label, e.g. RM"
                  />
                  <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeRecipient(ri)}>
                    Remove recipient
                  </button>
                </div>
                {r.channels.map((c, ci) => {
                  const key = channelKey(ri, ci);
                  const mode = templateMode[key] ?? 'custom';
                  const selectedTemplate = templates.find((t) => t.id === mode);
                  return (
                    <div key={ci} style={{ marginBottom: 8 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                        <SelectField
                          style={{ flex: 1 }}
                          value={c.type}
                          onChange={(e) => setChannel(ri, ci, { type: e.target.value as Channel })}
                          options={CHANNEL_OPTIONS}
                        />
                        <TextField
                          style={{ flex: 1 }}
                          value={c.field}
                          onChange={(e) => setChannel(ri, ci, { field: e.target.value })}
                          placeholder={c.type === 'whatsapp' ? 'field with the phone number, e.g. me_phone' : 'field with the address, e.g. me_email'}
                        />
                        {c.type === 'whatsapp' && !selectedTemplate ? (
                          <TextAreaField
                            style={{ flex: 2 }}
                            value={c.template}
                            onChange={(e) => setChannel(ri, ci, { template: e.target.value })}
                            placeholder="<template id>~var1~var2~... e.g. 1770836~{{me_full_name}}~May~{{amount}}"
                          />
                        ) : c.type !== 'whatsapp' ? (
                          <TextAreaField
                            style={{ flex: 2 }}
                            value={c.template}
                            onChange={(e) => setChannel(ri, ci, { template: e.target.value })}
                            placeholder="Message, e.g. Hi {{me_full_name}}, please follow up."
                          />
                        ) : (
                          <div style={{ flex: 2, fontSize: 12, alignSelf: 'center' }}>
                            <code className="efd-mono">{c.template}</code>
                          </div>
                        )}
                        <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeChannel(ri, ci)}>
                          Remove
                        </button>
                      </div>
                      {c.type === 'whatsapp' && templates.length > 0 && (
                        <div style={{ marginTop: 6, marginLeft: 'calc(25% + 8px)', maxWidth: '75%' }}>
                          <SelectField
                            value={mode}
                            onChange={(e) => applyTemplateSelection(ri, ci, e.target.value)}
                            options={[{ value: 'custom', label: 'Custom (type the template string manually)' }, ...templates.map((t) => ({ value: t.id, label: t.name }))]}
                          />
                          {selectedTemplate && (
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                              {selectedTemplate.variables.map((label, vi) => (
                                <TextField
                                  key={vi}
                                  style={{ flex: '1 1 160px' }}
                                  value={(templateVars[key] ?? [])[vi] ?? ''}
                                  onChange={(e) => setTemplateVar(ri, ci, vi, e.target.value)}
                                  placeholder={`${label} → field name`}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {r.channels.some((c) => c.type === 'whatsapp') && (
                  <div className="efd-hint" style={{ marginBottom: 8 }}>
                    WhatsApp needs a Meta-approved template — the field above must be{' '}
                    <code className="efd-mono">&lt;numeric template id&gt;~var1~var2~...</code>, in order, no template name. Set up the
                    credential under Settings → Channels first.
                  </div>
                )}
                <button type="button" className="efd-btn efd-sm" onClick={() => addChannel(ri)}>
                  + Channel
                </button>
              </div>
            ))}
            <button type="button" className="efd-btn efd-sm" onClick={addRecipient}>
              + Recipient
            </button>
          </div>

          <div className="efd-form-sec">Guardrails (optional)</div>
          <Field label="Prevent repeat/overload sends">
            <SwitchField
              checked={guardrailsOn}
              onChange={(checked) => set('guardrails', checked ? { identityField: '' } : null)}
              label={guardrailsOn ? 'On' : 'Off'}
            />
          </Field>
          {guardrailsOn && (
            <>
              <Field
                label="Identity field"
                required
                error={errors.identityField}
                hint="A field that uniquely identifies each recipient across runs, e.g. cspCode or id."
              >
                <TextField
                  value={values.guardrails?.identityField ?? ''}
                  onChange={(e) => setGuardrails({ identityField: e.target.value })}
                  placeholder="cspCode"
                />
              </Field>
              <Field label="Cooldown (days, optional)" hint="Don't re-send to the same recipient/channel more often than this.">
                <TextField
                  value={values.guardrails?.cooldownDays ?? ''}
                  onChange={(e) => setGuardrails({ cooldownDays: e.target.value ? Number(e.target.value) : undefined })}
                  placeholder="1"
                />
              </Field>
              <Field label="Max nudges (optional)" hint="Stop sending to a recipient/channel after this many sends, ever.">
                <TextField
                  value={values.guardrails?.maxNudges ?? ''}
                  onChange={(e) => setGuardrails({ maxNudges: e.target.value ? Number(e.target.value) : undefined })}
                  placeholder="4"
                />
              </Field>
            </>
          )}
        </div>
      </form>
    </Drawer>
  );
}
