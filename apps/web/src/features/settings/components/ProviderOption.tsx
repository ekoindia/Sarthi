import React from 'react';
import type { ProviderId, ProviderStatus } from '../types';
import { StatusChip } from './StatusChip';

export interface ProviderOptionProps {
  status: ProviderStatus;
  selected: boolean;
  onSelect: (id: ProviderId) => void;
  keyDraft: string;
  onKeyDraftChange: (id: ProviderId, value: string) => void;
  onSaveKey: (id: ProviderId) => void;
  onClearKey: (id: ProviderId) => void;
  keyBusy: boolean;
  modelDraft?: string;
  onModelDraftChange?: (value: string) => void;
}

/** One radio row for a single provider (docs/architecture/llm-provider-architecture.md §6.2). */
export function ProviderOption({
  status,
  selected,
  onSelect,
  keyDraft,
  onKeyDraftChange,
  onSaveKey,
  onClearKey,
  keyBusy,
  modelDraft,
  onModelDraftChange,
}: ProviderOptionProps) {
  return (
    <div className={`eko-settings-provider${selected ? ' eko-settings-provider--selected' : ''}`}>
      <label className="eko-settings-provider__radio">
        <input
          type="radio"
          name="llm-provider"
          value={status.id}
          checked={selected}
          onChange={() => onSelect(status.id)}
          data-testid={`settings-provider-${status.id}`}
        />
        <span className="eko-settings-provider__label">{status.label}</span>
        <StatusChip status={status} />
      </label>
      <p className="eko-settings-provider__help">{status.helpText}</p>

      {status.needsKey && (
        <div className="eko-settings-provider__key">
          {status.hasKey && <span className="eko-settings-provider__saved">key saved &#10003;</span>}
          <input
            type="password"
            placeholder={status.hasKey ? 'Replace API key…' : 'API key…'}
            value={keyDraft}
            onChange={(e) => onKeyDraftChange(status.id, e.target.value)}
            data-testid={`settings-${status.id}-key`}
            autoComplete="off"
          />
          <button
            type="button"
            disabled={keyBusy || keyDraft.trim() === ''}
            onClick={() => onSaveKey(status.id)}
            data-testid={`settings-${status.id}-save-key`}
          >
            Save key
          </button>
          {status.hasKey && (
            <button
              type="button"
              disabled={keyBusy}
              onClick={() => onClearKey(status.id)}
              data-testid={`settings-${status.id}-clear-key`}
            >
              Clear key
            </button>
          )}
        </div>
      )}

      {status.needsModel && (
        <div className="eko-settings-provider__model">
          <input
            type="text"
            placeholder="Model (e.g. anthropic/claude-sonnet-5)"
            value={modelDraft ?? ''}
            onChange={(e) => onModelDraftChange?.(e.target.value)}
            data-testid={`settings-${status.id}-model`}
          />
        </div>
      )}
    </div>
  );
}
