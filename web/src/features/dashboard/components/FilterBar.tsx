import React from 'react';
import type { Business, Channel, GoalType, PaceStatus, Session } from '../../entities/types';
import type { DashboardFilters, PlanStatus } from '../types';
import { MultiSelectDropdown } from './MultiSelectDropdown';

const GOAL_TYPES: Array<{ value: GoalType | 'all'; label: string }> = [
  { value: 'all', label: 'All types' },
  { value: 'monthly_recurring', label: 'Monthly' },
  { value: 'one_time', label: 'One-time' },
];

const CHANNELS: Array<{ value: Channel | 'all'; label: string }> = [
  { value: 'all', label: 'All channels' },
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'call', label: 'Call' },
];

const PLAN_STATUSES: Array<{ value: PlanStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All plan status' },
  { value: 'verified', label: 'Verified' },
  { value: 'running', label: 'Running' },
  { value: 'parked', label: 'Parked' },
  { value: 'failed', label: 'Failed' },
];

const PACE_STATUSES: Array<{ value: PaceStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All pace' },
  { value: 'on_track', label: 'On track' },
  { value: 'at_risk', label: 'At risk' },
  { value: 'achieved', label: 'Achieved' },
  { value: 'missed', label: 'Missed' },
];

/**
 * The segmentation surface for functional-spec §7.2's four required axes
 * (Business, Goal type, Channel, Plan status) plus the two secondary axes
 * (Pace status, Tier/Region) it names as business-configurable extras. All
 * filters AND-combine (§7.5 AC6) — this component only ever writes into the
 * shared `filters` object, it never fans out to separate screens.
 */
export function FilterBar({
  filters,
  setFilter,
  clear,
  session,
  businesses,
}: {
  filters: DashboardFilters;
  setFilter: <K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) => void;
  clear: () => void;
  session: Session;
  businesses: Business[];
}) {
  const isOperator = session.role === 'operator';

  const selectedBusinessIds = filters.business_ids ?? [];
  const allBusinessesSelected = selectedBusinessIds.length === 0;

  const hasAnyFilter =
    !!filters.business_id ||
    (filters.business_ids && filters.business_ids.length > 0) ||
    !!filters.goal_type ||
    !!filters.channel ||
    !!filters.plan_status ||
    !!filters.pace_status ||
    !!filters.tier ||
    !!filters.geo_state;

  return (
    <div className="efd-filters efd-filters--bar">
      {isOperator ? (
        <MultiSelectDropdown
          label="Businesses"
          options={businesses.map((b) => ({ value: b.id, label: b.name }))}
          selected={selectedBusinessIds}
          onChange={(next) => setFilter('business_ids', next.length ? next : undefined)}
        />
      ) : (
        <span className="efd-tag">{businesses.find((b) => b.id === session.businessId)?.name ?? 'Your business'}</span>
      )}

      <select
        className="efd-select"
        aria-label="Filter by Goal type"
        value={filters.goal_type ?? 'all'}
        onChange={(e) => setFilter('goal_type', e.target.value === 'all' ? undefined : (e.target.value as GoalType))}
      >
        {GOAL_TYPES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>

      <select
        className="efd-select"
        aria-label="Filter by Channel"
        value={filters.channel ?? 'all'}
        onChange={(e) => setFilter('channel', e.target.value === 'all' ? undefined : (e.target.value as Channel))}
      >
        {CHANNELS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>

      <select
        className="efd-select"
        aria-label="Filter by Plan status"
        value={filters.plan_status ?? 'all'}
        onChange={(e) => setFilter('plan_status', e.target.value === 'all' ? undefined : (e.target.value as PlanStatus))}
      >
        {PLAN_STATUSES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>

      <select
        className="efd-select"
        aria-label="Filter by Pace"
        value={filters.pace_status ?? 'all'}
        onChange={(e) => setFilter('pace_status', e.target.value === 'all' ? undefined : (e.target.value as PaceStatus))}
      >
        {PACE_STATUSES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>

      <input
        className="efd-inp efd-filters__text"
        value={filters.tier ?? ''}
        placeholder="Tier"
        aria-label="Filter by Tier"
        onChange={(e) => setFilter('tier', e.target.value || undefined)}
      />
      <input
        className="efd-inp efd-filters__text"
        value={filters.geo_state ?? ''}
        placeholder="Region"
        aria-label="Filter by Region"
        onChange={(e) => setFilter('geo_state', e.target.value || undefined)}
      />

      {hasAnyFilter && (
        <button type="button" className="efd-reset" onClick={clear}>
          Clear filters
        </button>
      )}
    </div>
  );
}
