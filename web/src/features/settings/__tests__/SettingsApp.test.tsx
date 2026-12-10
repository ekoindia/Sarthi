import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SettingsApp } from '../SettingsApp';
import * as settingsApi from '../api/settingsApi';
import * as usersApi from '../api/usersApi';
import type { LlmSettings } from '../types';

// docs/architecture/llm-provider-architecture.md §6 — Settings UI acceptance:
// operator can select/configure a provider, keys are write-only, fail-loud banner
// shows when the active provider isn't usable.
// docs/product/team-management-prd.md §6 — Change B role-aware gate: business_admin -> Team,
// operator -> LLM Provider (unchanged), standard_user -> no reachable section.

vi.mock('../api/settingsApi', () => ({
  getLlmSettings: vi.fn(),
  saveLlmSelection: vi.fn(),
  saveLlmKey: vi.fn(),
  deleteLlmKey: vi.fn(),
  testLlmProvider: vi.fn(),
}));

vi.mock('../api/usersApi', () => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  setUserStatus: vi.fn(),
}));

function baseSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return {
    provider: null,
    openrouterModel: null,
    activeConfigured: false,
    providers: [
      {
        id: 'anthropic',
        label: 'Anthropic API',
        needsKey: true,
        needsModel: false,
        helpText: 'Calls the Anthropic Messages API directly with your API key.',
        hasKey: false,
        configured: false,
        detail: 'No API key saved yet',
      },
      {
        id: 'openrouter',
        label: 'OpenRouter API',
        needsKey: true,
        needsModel: true,
        helpText: 'Calls OpenRouter with your API key and chosen model.',
        hasKey: false,
        configured: false,
        detail: 'No API key or model saved yet',
      },
      {
        id: 'claude_cli',
        label: 'Claude Subscription',
        needsKey: false,
        needsModel: false,
        helpText: 'Uses the local Claude Code CLI.',
        hasKey: false,
        configured: false,
        detail: 'claude CLI not found on PATH',
      },
      {
        id: 'offline',
        label: 'Offline · deterministic (test only)',
        needsKey: false,
        needsModel: false,
        helpText: 'Not a real model — planning is templated.',
        hasKey: false,
        configured: true,
        detail: 'Always available — no setup needed',
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(settingsApi.getLlmSettings).mockReset();
  vi.mocked(settingsApi.saveLlmSelection).mockReset();
  vi.mocked(settingsApi.saveLlmKey).mockReset();
  vi.mocked(settingsApi.deleteLlmKey).mockReset();
  vi.mocked(settingsApi.testLlmProvider).mockReset();
  vi.mocked(usersApi.listUsers).mockReset();
});

describe('SettingsApp — role-aware gate (Change B)', () => {
  it('renders Team, not the LLM provider card, for a business_admin viewer', async () => {
    vi.mocked(usersApi.listUsers).mockResolvedValue({ users: [] });
    render(<SettingsApp viewer={{ role: 'business_admin', userId: 'u-1', businessName: 'Acme' }} />);

    expect(await screen.findByTestId('settings-team')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-card')).not.toBeInTheDocument();
    expect(settingsApi.getLlmSettings).not.toHaveBeenCalled();
  });

  it('renders the card for an operator', async () => {
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(baseSettings());
    render(<SettingsApp viewer={{ role: 'operator' }} />);

    expect(await screen.findByTestId('settings-card')).toBeInTheDocument();
    expect(usersApi.listUsers).not.toHaveBeenCalled();
  });

  it('exposes no Team or LLM Provider content for a standard_user, even at /settings directly', async () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <SettingsApp viewer={{ role: 'standard_user' }} />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('settings-team')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-card')).not.toBeInTheDocument();
    expect(usersApi.listUsers).not.toHaveBeenCalled();
    expect(settingsApi.getLlmSettings).not.toHaveBeenCalled();
  });
});

describe('SettingsApp — provider selection and fail-loud banner', () => {
  it('shows the fail-loud banner when no provider is selected yet', async () => {
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(baseSettings());
    render(<SettingsApp />);

    expect(await screen.findByTestId('settings-failloud-banner')).toHaveTextContent(
      'Connect an LLM provider in Settings'
    );
  });

  it('hides the fail-loud banner once the active provider is configured', async () => {
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(
      baseSettings({ provider: 'offline', activeConfigured: true })
    );
    render(<SettingsApp />);

    await screen.findByTestId('settings-card');
    expect(screen.queryByTestId('settings-failloud-banner')).not.toBeInTheDocument();
    expect(screen.getByText('Active provider:')).toBeInTheDocument();
    expect(screen.getByText('Offline · deterministic (test only)', { selector: 'strong' })).toBeInTheDocument();
  });

  it('selecting a provider and saving calls saveLlmSelection with that provider', async () => {
    const user = userEvent.setup();
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(baseSettings());
    vi.mocked(settingsApi.saveLlmSelection).mockResolvedValue({
      ok: true,
      ...baseSettings({ provider: 'offline', activeConfigured: true }),
    } as any);

    render(<SettingsApp />);
    await screen.findByTestId('settings-card');

    await user.click(screen.getByTestId('settings-provider-offline'));
    await user.click(screen.getByTestId('settings-save'));

    await waitFor(() =>
      expect(settingsApi.saveLlmSelection).toHaveBeenCalledWith({ provider: 'offline', openrouterModel: undefined })
    );
  });

  it('saving an API key sends it write-only and never renders it back', async () => {
    const user = userEvent.setup();
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(baseSettings());
    vi.mocked(settingsApi.saveLlmKey).mockResolvedValue({ ok: true });

    render(<SettingsApp />);
    await screen.findByTestId('settings-card');

    const keyInput = screen.getByTestId('settings-anthropic-key') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    await user.type(keyInput, 'sk-ant-super-secret');
    await user.click(screen.getByTestId('settings-anthropic-save-key'));

    await waitFor(() => expect(settingsApi.saveLlmKey).toHaveBeenCalledWith('anthropic', 'sk-ant-super-secret'));
    // The mocked getLlmSettings response never includes the key material, and the
    // component never echoes the typed value into any other node in the DOM.
    expect(screen.queryByText('sk-ant-super-secret')).not.toBeInTheDocument();
  });

  it('testing the selected provider surfaces the returned detail text', async () => {
    const user = userEvent.setup();
    vi.mocked(settingsApi.getLlmSettings).mockResolvedValue(
      baseSettings({ provider: 'claude_cli', activeConfigured: false })
    );
    vi.mocked(settingsApi.testLlmProvider).mockResolvedValue({
      provider: 'claude_cli',
      configured: false,
      detail: 'claude CLI not found on PATH',
    });

    render(<SettingsApp />);
    await screen.findByTestId('settings-card');

    await user.click(screen.getByTestId('settings-test'));

    expect(await screen.findByTestId('settings-test-detail')).toHaveTextContent('claude CLI not found on PATH');
  });
});
