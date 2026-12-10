import React, { useEffect, useState } from 'react';
import { Field, TextAreaField, TextField } from '../../entities/components/FormField';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import {
  deleteDataSourceCredential,
  listDataSourceCredentials,
  saveDataSourceCredential,
  testDataSourceCredential,
} from '../api/dataSourceCredentialsApi';
import { ChannelApiError } from '../types';
import type { DataSourceCredentialStatus } from '../types';

const EMPTY_FORM = { key: '', label: '', serviceAccountJson: '' };

/**
 * Settings → Data Sources: saves the credential a Job's `data_source.secretKey`
 * points at — today, a Google service-account JSON key for the google_sheet
 * data source (apps/server/src/dataSourceCredentials). The JSON is stored
 * encrypted (settings/secrets.js) and never echoed back, including here.
 */
export function DataSourcesPage() {
  const [credentials, setCredentials] = useState<DataSourceCredentialStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [testState, setTestState] = useState<Record<string, { spreadsheetId: string; range: string; result: string | null; testing: boolean }>>({});

  const load = () => {
    listDataSourceCredentials()
      .then((res) => {
        setCredentials(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ChannelApiError ? err.message : 'Failed to load data source credentials.'));
  };

  useEffect(load, []);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);
    if (!form.key.trim() || !form.serviceAccountJson.trim()) {
      setFormError('Key and the service-account JSON are required.');
      return;
    }
    setSaving(true);
    try {
      await saveDataSourceCredential(form.key.trim(), { label: form.label.trim() || undefined, serviceAccountJson: form.serviceAccountJson });
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      if (err instanceof ChannelApiError && err.fieldErrors?.length) {
        const next: Record<string, string> = {};
        for (const fe of err.fieldErrors) next[fe.field] = fe.reason;
        setFieldErrors(next);
      } else {
        setFormError(err instanceof ChannelApiError ? err.message : 'Failed to save.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (key: string) => {
    if (!window.confirm(`Remove the "${key}" credential? Any Job referencing it will stop being able to read its Google Sheet.`)) return;
    await deleteDataSourceCredential(key);
    load();
  };

  const handleTest = async (key: string) => {
    const t = testState[key] ?? { spreadsheetId: '', range: '', result: null, testing: false };
    if (!t.spreadsheetId.trim()) return;
    setTestState((prev) => ({ ...prev, [key]: { ...t, testing: true, result: null } }));
    try {
      const result = await testDataSourceCredential(key, t.spreadsheetId.trim(), t.range.trim() || undefined);
      const summary = result.ok
        ? t.range
          ? `Read ${result.row_count ?? 0} row(s).`
          : `Connected. Tabs: ${(result.sheet_titles ?? []).join(', ')}`
        : `Failed: ${result.error}`;
      setTestState((prev) => ({ ...prev, [key]: { ...t, testing: false, result: summary } }));
    } catch (err) {
      setTestState((prev) => ({ ...prev, [key]: { ...t, testing: false, result: err instanceof ChannelApiError ? err.message : 'Test failed.' } }));
    }
  };

  return (
    <div>
      <div className="efd-sec-intro">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="efd-eyebrow">Settings · Data Sources</div>
          <div className="efd-h2">Data Sources</div>
          <p>
            The credential a Job's Google Sheet data source points at by name (its <code className="efd-mono">secretKey</code>{' '}
            field). Create a Google Cloud service account, download its JSON key, share the target sheet with its{' '}
            <code className="efd-mono">client_email</code> (Viewer access), then save the JSON here under a name you'll reuse in
            the Job form.
          </p>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !credentials && <EmptyState message="Loading…" />}

      {credentials && (
        <>
          {credentials.length > 0 && (
            <div className="efd-tablewrap" style={{ marginBottom: 16 }}>
              <table className="efd-table">
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Label</th>
                    <th aria-label="actions" />
                  </tr>
                </thead>
                <tbody>
                  {credentials.map((c) => {
                    const t = testState[c.key] ?? { spreadsheetId: '', range: '', result: null, testing: false };
                    return (
                      <tr key={c.key}>
                        <td className="efd-mono">{c.key}</td>
                        <td>
                          {c.label}
                          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
                            <TextField
                              style={{ maxWidth: 180 }}
                              value={t.spreadsheetId}
                              onChange={(e) => setTestState((prev) => ({ ...prev, [c.key]: { ...t, spreadsheetId: e.target.value } }))}
                              placeholder="Spreadsheet ID"
                            />
                            <TextField
                              style={{ maxWidth: 140 }}
                              value={t.range}
                              onChange={(e) => setTestState((prev) => ({ ...prev, [c.key]: { ...t, range: e.target.value } }))}
                              placeholder="Range (optional)"
                            />
                            <button type="button" className="efd-btn efd-sm" disabled={t.testing || !t.spreadsheetId.trim()} onClick={() => handleTest(c.key)}>
                              {t.testing ? 'Testing…' : 'Test'}
                            </button>
                          </div>
                          {t.result && <div className="efd-hint" style={{ marginTop: 4 }}>{t.result}</div>}
                        </td>
                        <td>
                          <button type="button" className="efd-btn efd-sm efd-danger" onClick={() => handleDelete(c.key)}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="efd-form-sec efd-first">Add a credential</div>
          <form onSubmit={handleSave} noValidate>
            {formError && (
              <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
                {formError}
              </div>
            )}
            <div className="efd-form-grid">
              <Field label="Key" required error={fieldErrors.key} hint="What you'll type into a Job's data source secretKey field.">
                <TextField value={form.key} onChange={(e) => set('key', e.target.value)} placeholder="sheets.calling" />
              </Field>
              <Field label="Label (optional)">
                <TextField value={form.label} onChange={(e) => set('label', e.target.value)} placeholder="Calling Sheet" />
              </Field>
              <Field label="Service-account JSON" required error={fieldErrors.serviceAccountJson} full hint="Paste the whole downloaded key file's contents.">
                <TextAreaField rows={6} value={form.serviceAccountJson} onChange={(e) => set('serviceAccountJson', e.target.value)} />
              </Field>
            </div>
            <button type="submit" className="efd-btn efd-primary" disabled={saving} style={{ marginTop: 12 }}>
              {saving ? 'Saving…' : 'Save credential'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
