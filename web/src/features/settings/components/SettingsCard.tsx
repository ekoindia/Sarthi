import React, { useEffect, useState } from 'react';
import { useLlmSettings } from '../hooks/useLlmSettings';
import type { ProviderId } from '../types';
import { ProviderOption } from './ProviderOption';
import { FailLoudBanner } from './FailLoudBanner';

/**
 * The one-card Settings → LLM Provider screen (docs/architecture/llm-provider-architecture.md §6.2):
 * radio group of the four providers, per-provider key/model fields, Test/Save, and the
 * fail-loud banner when the active provider isn't usable.
 */
export function SettingsCard() {
  const { settings, loading, error, saveSelection, saveKey, clearKey, testProvider } = useLlmSettings();

  const [pendingSelection, setPendingSelection] = useState<ProviderId | null>(null);
  const [modelDraft, setModelDraft] = useState('');
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [keyBusyProvider, setKeyBusyProvider] = useState<ProviderId | null>(null);
  const [testing, setTesting] = useState(false);
  const [testDetail, setTestDetail] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setPendingSelection((prev) => prev ?? settings.provider);
    setModelDraft((prev) => (prev === '' ? settings.openrouterModel ?? '' : prev));
  }, [settings]);

  if (loading && !settings) {
    return <div className="eko-settings-card">Loading LLM provider settings…</div>;
  }

  if (error && !settings) {
    return (
      <div className="eko-settings-card">
        <p className="eko-settings-error">{error}</p>
      </div>
    );
  }

  if (!settings) return null;

  const selected = pendingSelection ?? settings.provider;
  const activeStatus = settings.providers.find((p) => p.id === settings.provider) ?? null;
  const showFailLoud = !settings.provider || !(activeStatus && activeStatus.configured);

  async function handleSave() {
    if (!selected) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      await saveSelection(selected, selected === 'openrouter' ? modelDraft : undefined);
      setSaveMessage('Saved.');
    } catch (err) {
      setSaveMessage(err instanceof Error ? err.message : 'Failed to save.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveKey(providerId: ProviderId) {
    const value = keyDrafts[providerId] ?? '';
    if (!value.trim()) return;
    setKeyBusyProvider(providerId);
    try {
      await saveKey(providerId, value.trim());
      setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
    } finally {
      setKeyBusyProvider(null);
    }
  }

  async function handleClearKey(providerId: ProviderId) {
    setKeyBusyProvider(providerId);
    try {
      await clearKey(providerId);
    } finally {
      setKeyBusyProvider(null);
    }
  }

  async function handleTest() {
    if (!selected) return;
    setTesting(true);
    setTestDetail(null);
    try {
      const result = await testProvider(selected);
      setTestDetail(result.detail);
    } catch (err) {
      setTestDetail(err instanceof Error ? err.message : 'Test failed.');
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="eko-settings-card" data-testid="settings-card">
      <h2>LLM Provider</h2>

      {showFailLoud && <FailLoudBanner />}

      <div className="eko-settings-providers">
        {settings.providers.map((status) => (
          <ProviderOption
            key={status.id}
            status={status}
            selected={selected === status.id}
            onSelect={setPendingSelection}
            keyDraft={keyDrafts[status.id] ?? ''}
            onKeyDraftChange={(id, value) => setKeyDrafts((prev) => ({ ...prev, [id]: value }))}
            onSaveKey={handleSaveKey}
            onClearKey={handleClearKey}
            keyBusy={keyBusyProvider === status.id}
            modelDraft={status.id === 'openrouter' ? modelDraft : undefined}
            onModelDraftChange={status.id === 'openrouter' ? setModelDraft : undefined}
          />
        ))}
      </div>

      <div className="eko-settings-actions">
        <button type="button" onClick={handleTest} disabled={!selected || testing} data-testid="settings-test">
          {testing ? 'Testing…' : 'Test connection'}
        </button>
        <button type="button" onClick={handleSave} disabled={!selected || saving} data-testid="settings-save">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      {testDetail && <p className="eko-settings-detail" data-testid="settings-test-detail">{testDetail}</p>}
      {saveMessage && <p className="eko-settings-detail" data-testid="settings-save-message">{saveMessage}</p>}

      <p className="eko-settings-active">
        Active provider:{' '}
        <strong>{activeStatus ? activeStatus.label : 'None selected'}</strong>
      </p>
    </div>
  );
}
