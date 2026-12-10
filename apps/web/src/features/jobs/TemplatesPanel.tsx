import React, { useEffect, useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { Field, TextField } from '../entities/components/FormField';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { ApiRequestError } from '../entities/api/http';
import { createWhatsAppTemplate, deleteWhatsAppTemplate, listWhatsAppTemplates, updateWhatsAppTemplate } from './api/whatsappTemplates';
import type { WhatsAppTemplate } from './types';

const EMPTY_FORM = { name: '', templateId: '', variables: [''] };

/**
 * "WhatsApp Templates" — save a template once (numeric ID + ordered variable
 * labels), then pick it from a list in JobForm instead of hand-typing
 * "<id>~var1~var2~..." for every WhatsApp channel. Purely an authoring aid —
 * the saved template is never referenced at send time; JobForm still just
 * writes the final string into channel.template (see JobForm.tsx).
 */
export function TemplatesPanel({ businessId, onClose }: { businessId?: string; onClose: () => void }) {
  const [templates, setTemplates] = useState<WhatsAppTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<WhatsAppTemplate | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = () => {
    listWhatsAppTemplates({ business_id: businessId })
      .then((res) => {
        setTemplates(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load templates.'));
  };

  useEffect(load, [businessId]);

  const startCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
  };
  const startEdit = (t: WhatsAppTemplate) => {
    setEditing(t);
    setForm({ name: t.name, templateId: t.template_id, variables: t.variables.length ? t.variables : [''] });
    setFormError(null);
  };

  const setVariable = (i: number, value: string) =>
    setForm((prev) => ({ ...prev, variables: prev.variables.map((v, idx) => (idx === i ? value : v)) }));
  const addVariable = () => setForm((prev) => ({ ...prev, variables: [...prev.variables, ''] }));
  const removeVariable = (i: number) => setForm((prev) => ({ ...prev, variables: prev.variables.filter((_, idx) => idx !== i) }));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const variables = form.variables.map((v) => v.trim()).filter(Boolean);
    if (!form.name.trim() || !/^\d+$/.test(form.templateId.trim())) {
      setFormError('Name and a numeric template ID are required.');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await updateWhatsAppTemplate(editing.id, { name: form.name.trim(), template_id: form.templateId.trim(), variables });
      } else {
        await createWhatsAppTemplate({ business_id: businessId, name: form.name.trim(), template_id: form.templateId.trim(), variables });
      }
      startCreate();
      load();
    } catch (err) {
      setFormError(err instanceof ApiRequestError ? err.message : 'Failed to save.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (t: WhatsAppTemplate) => {
    if (!window.confirm(`Delete template "${t.name}"? Jobs already using its string keep working; you just can't re-pick it.`)) return;
    await deleteWhatsAppTemplate(t.id);
    if (editing?.id === t.id) startCreate();
    load();
  };

  return (
    <Drawer title="WhatsApp Templates" onClose={onClose} wide>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !templates && <EmptyState message="Loading…" />}

      {templates && (
        <>
          {templates.length > 0 && (
            <div className="efd-tablewrap" style={{ marginBottom: 16 }}>
              <table className="efd-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Template ID</th>
                    <th>Variables (in order)</th>
                    <th aria-label="actions" />
                  </tr>
                </thead>
                <tbody>
                  {templates.map((t) => (
                    <tr key={t.id}>
                      <td>{t.name}</td>
                      <td className="efd-mono">{t.template_id}</td>
                      <td>{t.variables.join(', ') || '—'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => startEdit(t)}>
                            Edit
                          </button>
                          <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => handleDelete(t)}>
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="efd-form-sec efd-first">{editing ? `Edit "${editing.name}"` : 'New template'}</div>
          <form onSubmit={handleSave} noValidate>
            {formError && (
              <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
                {formError}
              </div>
            )}
            <div className="efd-form-grid">
              <Field label="Name" required>
                <TextField value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="CSP inactivity nudge" />
              </Field>
              <Field label="Template ID" required hint="The numeric ID from your WhatsApp provider (Meta-approved template).">
                <TextField value={form.templateId} onChange={(e) => setForm((p) => ({ ...p, templateId: e.target.value }))} placeholder="1770836" />
              </Field>
              <div className="efd-full">
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Variables, in order</div>
                {form.variables.map((v, i) => (
                  <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <TextField style={{ flex: 1 }} value={v} onChange={(e) => setVariable(i, e.target.value)} placeholder={`Variable ${i + 1}, e.g. CSP Name`} />
                    <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => removeVariable(i)}>
                      Remove
                    </button>
                  </div>
                ))}
                <button type="button" className="efd-btn efd-sm" onClick={addVariable}>
                  + Variable
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button type="submit" className="efd-btn efd-primary" disabled={saving}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Create template'}
              </button>
              {editing && (
                <button type="button" className="efd-btn" onClick={startCreate}>
                  Cancel edit
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </Drawer>
  );
}
