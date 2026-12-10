import React, { useState } from 'react';
import { Drawer } from '../../entities/components/Drawer';
import { Field, SelectField, TextField } from '../../entities/components/FormField';
import { ApiRequestError } from '../../entities/api/http';
import type { DashboardFilters, DashboardSegment, DashboardSegmentInput, SegmentVisibility } from '../types';

function filtersToInput(filters: DashboardFilters, name: string, visibility: SegmentVisibility): DashboardSegmentInput {
  return {
    name,
    visibility,
    filter_business_ids: filters.business_ids ?? (filters.business_id ? [filters.business_id] : null),
    filter_goal_types: filters.goal_type ? [filters.goal_type] : null,
    filter_channels: filters.channel ? [filters.channel] : null,
    filter_pace_status: filters.pace_status ? [filters.pace_status] : null,
    filter_plan_status: filters.plan_status ? [filters.plan_status] : null,
    filter_tags: filters.tier ? [filters.tier] : null,
    filter_date_range: filters.period_from && filters.period_to ? { from: filters.period_from, to: filters.period_to } : null,
  };
}

function segmentToFilters(segment: DashboardSegment): DashboardFilters {
  return {
    business_ids: segment.filter_business_ids ?? undefined,
    goal_type: segment.filter_goal_types?.[0],
    channel: segment.filter_channels?.[0],
    plan_status: segment.filter_plan_status?.[0],
    pace_status: segment.filter_pace_status?.[0],
    tier: segment.filter_tags?.[0],
    period_from: segment.filter_date_range?.from,
    period_to: segment.filter_date_range?.to,
  };
}

/**
 * Named, saved filter slices (data-model §1.9) — "reopen the same view" per
 * api-contract §9.6. Reusing this feature's URL-shareable filter state means a
 * saved segment and a plain shared link are the same underlying mechanism.
 */
export function SavedSegmentsBar({
  segments,
  currentFilters,
  onApply,
  onSave,
  onDelete,
  canSavePlatform,
}: {
  segments: DashboardSegment[];
  currentFilters: DashboardFilters;
  onApply: (filters: DashboardFilters) => void;
  onSave: (input: DashboardSegmentInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  canSavePlatform: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<SegmentVisibility>('private');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setError('Give this segment a name.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(filtersToInput(currentFilters, name.trim(), visibility));
      setSaving(false);
      setName('');
      setVisibility('private');
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Failed to save segment');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
      <span className="efd-lbl" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--efd-ink-mute)', fontWeight: 600 }}>
        Saved segments
      </span>
      {segments.map((s) => (
        <span key={s.id} className="efd-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            style={{ background: 'none', border: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
            onClick={() => onApply(segmentToFilters(s))}
          >
            {s.name}
          </button>
          <button
            type="button"
            aria-label={`Delete segment ${s.name}`}
            style={{ background: 'none', border: 'none', color: 'var(--efd-ink-mute)', cursor: 'pointer', padding: 0, fontSize: 11 }}
            onClick={() => onDelete(s.id)}
          >
            ✕
          </button>
        </span>
      ))}
      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setSaving(true)}>
        + Save current view
      </button>

      {saving && (
        <Drawer
          title="Save this segment"
          context="Saves the currently applied filters as a named, reopenable slice."
          onClose={() => setSaving(false)}
          footer={
            <>
              <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setSaving(false)}>
                Cancel
              </button>
              <button type="button" className="efd-btn efd-sm efd-primary" disabled={busy} onClick={submit}>
                {busy ? 'Saving…' : 'Save segment'}
              </button>
            </>
          }
        >
          <Field label="Name" required error={error}>
            <TextField value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. AePS one-time KYC — at risk" />
          </Field>
          <Field label="Visibility" hint="Private is visible only to you; Business to your business's admins; Platform to every operator.">
            <SelectField
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as SegmentVisibility)}
              options={[
                { value: 'private', label: 'Private' },
                { value: 'business', label: 'Business' },
                ...(canSavePlatform ? [{ value: 'platform', label: 'Platform-wide' }] : []),
              ]}
            />
          </Field>
        </Drawer>
      )}
    </div>
  );
}
