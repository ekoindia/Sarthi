import { useCallback, useEffect, useState } from 'react';
import { deleteLlmKey, getLlmSettings, saveLlmKey, saveLlmSelection, testLlmProvider } from '../api/settingsApi';
import { ApiError, LlmSettings, ProviderId, TestProviderResult } from '../types';

interface UseLlmSettingsResult {
  settings: LlmSettings | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  saveSelection: (provider: ProviderId, openrouterModel?: string | null) => Promise<void>;
  saveKey: (provider: ProviderId, apiKey: string) => Promise<void>;
  clearKey: (provider: ProviderId) => Promise<void>;
  testProvider: (provider: ProviderId) => Promise<TestProviderResult>;
}

function messageFor(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}

/** Data + mutations for the Settings → LLM Provider screen (docs/architecture/llm-provider-architecture.md §6). */
export function useLlmSettings(): UseLlmSettingsResult {
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getLlmSettings();
      setSettings(next);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const saveSelection = useCallback(
    async (provider: ProviderId, openrouterModel?: string | null) => {
      const result = await saveLlmSelection({ provider, openrouterModel });
      setSettings({
        provider: result.provider,
        openrouterModel: result.openrouterModel,
        providers: result.providers,
        activeConfigured: result.activeConfigured,
      });
    },
    []
  );

  const saveKey = useCallback(async (provider: ProviderId, apiKey: string) => {
    await saveLlmKey(provider, apiKey);
    await refresh();
  }, [refresh]);

  const clearKey = useCallback(async (provider: ProviderId) => {
    await deleteLlmKey(provider);
    await refresh();
  }, [refresh]);

  const testProvider = useCallback(async (provider: ProviderId) => {
    const result = await testLlmProvider(provider);
    await refresh();
    return result;
  }, [refresh]);

  return { settings, loading, error, refresh, saveSelection, saveKey, clearKey, testProvider };
}
