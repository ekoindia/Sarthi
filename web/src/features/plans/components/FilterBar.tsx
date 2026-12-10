import React from "react";
import type { BusinessRef, Channel, PlanStatus } from "../types";
import { CHANNEL_LABEL, PLAN_STATUS_LABEL } from "../formatters";

const STATUSES: PlanStatus[] = ["running", "verified", "parked", "failed"];
const CHANNELS: Channel[] = ["sms", "whatsapp", "email", "call"];

export interface QueueFilters {
  status: PlanStatus | "all";
  channel: Channel | "all";
  changedOnly: boolean;
  unacknowledgedOnly: boolean;
  businessId: string | "all";
}

export interface FilterBarProps {
  filters: QueueFilters;
  onChange: (next: QueueFilters) => void;
  statusCounts: Partial<Record<PlanStatus | "all", number>>;
  businesses?: BusinessRef[];
  showBusinessFilter: boolean;
}

export function FilterBar({
  filters,
  onChange,
  statusCounts,
  businesses,
  showBusinessFilter,
}: FilterBarProps) {
  const set = (patch: Partial<QueueFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="eko-filters">
      {showBusinessFilter && businesses && businesses.length > 0 && (
        <div className="eko-filter-row">
          <span className="eko-filter-row__label">Business</span>
          <select
            className="eko-select"
            value={filters.businessId}
            onChange={(e) => set({ businessId: e.target.value })}
            aria-label="Filter by business"
          >
            <option value="all">All businesses</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="eko-filter-row">
        <span className="eko-filter-row__label">Plan status</span>
        <div className="eko-seg">
          <button
            type="button"
            className={`eko-chip${filters.status === "all" ? " eko-chip--on" : ""}`}
            onClick={() => set({ status: "all" })}
          >
            All plans
            <span className="eko-chip__count">{statusCounts.all ?? 0}</span>
          </button>
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className={`eko-chip eko-chip--stat-${s}${filters.status === s ? " eko-chip--on" : ""}`}
              onClick={() => set({ status: s })}
            >
              <span className={`eko-chip__dot eko-chip__dot--${s}`} />
              {PLAN_STATUS_LABEL[s]}
              <span className="eko-chip__count">{statusCounts[s] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="eko-filter-row">
        <span className="eko-filter-row__label">Channel</span>
        <select
          className="eko-select"
          value={filters.channel}
          onChange={(e) => set({ channel: e.target.value as Channel | "all" })}
          aria-label="Filter by channel"
        >
          <option value="all">All channels</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {CHANNEL_LABEL[c]}
            </option>
          ))}
        </select>
      </div>

      <div className="eko-filter-row">
        <span className="eko-filter-row__label">Show</span>
        <div className="eko-seg">
          <button
            type="button"
            className={`eko-chip${filters.unacknowledgedOnly ? " eko-chip--on" : ""}`}
            onClick={() => set({ unacknowledgedOnly: !filters.unacknowledgedOnly })}
          >
            Unacknowledged only
          </button>
          <button
            type="button"
            className={`eko-chip${filters.changedOnly ? " eko-chip--on" : ""}`}
            onClick={() => set({ changedOnly: !filters.changedOnly })}
          >
            New / changed only
          </button>
        </div>
        {(filters.status !== "all" ||
          filters.channel !== "all" ||
          filters.changedOnly ||
          filters.unacknowledgedOnly ||
          filters.businessId !== "all") && (
          <button
            type="button"
            className="eko-reset"
            onClick={() =>
              onChange({
                status: "all",
                channel: "all",
                changedOnly: false,
                unacknowledgedOnly: false,
                businessId: "all",
              })
            }
          >
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}
