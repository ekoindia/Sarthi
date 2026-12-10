import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AgentPlanListParams } from "../api";
import { acknowledgePlan, exportWhatsAppNudges, ApiError } from "../api";
import { useAgentPlans } from "../hooks/useAgentPlans";
import { usePlanStatusCounts } from "../hooks/usePlanStatusCounts";
import { usePlanAckSummary } from "../hooks/usePlanAckSummary";
import type { BusinessRef } from "../types";
import { FilterBar, QueueFilters } from "./FilterBar";
import { PlanKpis } from "./PlanKpis";
import { PlanTable } from "./PlanTable";
import { useToast } from "./Toast";

const DEFAULT_FILTERS: QueueFilters = {
  status: "all",
  channel: "all",
  changedOnly: false,
  unacknowledgedOnly: true,
  businessId: "all",
};

export interface ReviewQueueProps {
  /** 'all' for a Platform Operator viewing across businesses, else a single business id. */
  scopeBusinessId: string | "all";
  businesses?: BusinessRef[];
  onOpenPlan: (planId: string | null) => void;
  /** Plan currently shown in the reading pane — highlighted with the §3.7 selection accent. */
  selectedPlanId?: string | null;
}

export function ReviewQueue({
  scopeBusinessId,
  businesses,
  onOpenPlan,
  selectedPlanId,
}: ReviewQueueProps) {
  const [filters, setFilters] = useState<QueueFilters>(DEFAULT_FILTERS);
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [exportingWhatsApp, setExportingWhatsApp] = useState(false);
  const { notify } = useToast();

  const businessId = filters.businessId !== "all" ? filters.businessId : undefined;
  const businessIds: string[] | "all" =
    scopeBusinessId === "all" ? (businessId ? [businessId] : "all") : [scopeBusinessId];

  const baseParams: Omit<AgentPlanListParams, "status" | "limit" | "cursor"> = {
    businessIds,
    channel: filters.channel !== "all" ? filters.channel : undefined,
    isNewSinceReview: filters.changedOnly ? true : undefined,
    acknowledged: filters.unacknowledgedOnly ? false : undefined,
    sort: "-is_new_since_review",
  };

  const { plans, loading, loadingMore, error, hasMore, totalCount, loadMore, patchPlan } =
    useAgentPlans({
      ...baseParams,
      status: filters.status !== "all" ? [filters.status] : undefined,
    });

  const statusCounts = usePlanStatusCounts(baseParams);
  const singleBusinessId = scopeBusinessId !== "all" ? scopeBusinessId : businessId;
  const ackSummary = usePlanAckSummary(singleBusinessId);

  // Open the top plan the moment the queue first has something to show, so a
  // fresh visit never lands on the empty "Select a plan to review" pane —
  // only fires once per mount, so explicitly going back to the list (which
  // sets selectedPlanId back to null) is never immediately overridden.
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current || loading || plans.length === 0) return;
    autoOpenedRef.current = true;
    onOpenPlan(plans[0].id);
  }, [loading, plans, onOpenPlan]);

  // Changing a filter refetches this list, but the reading pane on the right
  // otherwise keeps showing whatever plan was open before — even once it no
  // longer matches (e.g. switch Channel to WhatsApp while an SMS plan is
  // open). Re-arm the auto-open above so the moment the new filtered results
  // land, the pane jumps to the new top match instead of sitting stale.
  const filtersKey = JSON.stringify(filters);
  const prevFiltersKeyRef = useRef(filtersKey);
  useEffect(() => {
    if (prevFiltersKeyRef.current === filtersKey) return;
    prevFiltersKeyRef.current = filtersKey;
    autoOpenedRef.current = false;
    onOpenPlan(null);
  }, [filtersKey, onOpenPlan]);

  // Client-side text search over the already-fetched page — matches the
  // reference mockup's search box. Real fields only (goal title, partner
  // name/ref, business name); no server-side search endpoint exists for
  // this list yet, so this only searches what's currently loaded.
  const searchedPlans = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return plans;
    return plans.filter((p) =>
      [p.goal_title, p.micro_entrepreneur_name, p.micro_entrepreneur_ref, p.business_name]
        .filter(Boolean)
        .some((v) => v!.toLowerCase().includes(q))
    );
  }, [plans, search]);

  // Per explicit user request 2026-09-23: WhatsApp sends now go through the
  // user's own external WhatsApp platform, not TARA's internal sender — this
  // downloads today's real, acknowledged WhatsApp Nudges as an .xlsx
  // (name/phone/message) ready to feed into it. Needs one concrete business
  // (mirrors ackSummary's own singleBusinessId requirement below) — a
  // Platform Operator viewing "all" businesses must pick one first.
  async function handleExportWhatsApp() {
    if (!singleBusinessId) {
      notify("Pick a single business first to export its WhatsApp list.", "error");
      return;
    }
    setExportingWhatsApp(true);
    try {
      const result = await exportWhatsAppNudges(singleBusinessId);
      if (result.downloaded) {
        notify(
          `Exported ${result.exportedCount} WhatsApp message${result.exportedCount === 1 ? "" : "s"}${
            result.skippedCount ? ` (${result.skippedCount} skipped — no phone on file)` : ""
          }.`
        );
      } else {
        notify(result.message || "Nothing to export right now.");
      }
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not export the WhatsApp list — try again.", "error");
    } finally {
      setExportingWhatsApp(false);
    }
  }

  async function handleAcknowledge(planId: string) {
    setAcknowledgingId(planId);
    try {
      const updated = await acknowledgePlan(planId);
      patchPlan(planId, {
        status: updated.status,
        acknowledged_by: updated.acknowledged_by,
        acknowledged_at: updated.acknowledged_at,
        acknowledged_version: updated.acknowledged_version,
        is_new_since_review: updated.is_new_since_review,
      });
      notify("Plan acknowledged.");
    } catch {
      notify("Could not acknowledge this plan — try again.", "error");
    } finally {
      setAcknowledgingId(null);
    }
  }

  return (
    <div className="eko-review-queue">
      <div className="eko-section-intro">
        <div className="eko-eyebrow">Operations · The hero surface</div>
        <h2 className="eko-h2">Agent Plan Review Queue</h2>
        <p>Most urgent first — failed plans, then new ones needing a look. Open one to see why, and acknowledge or nudge the agent.</p>
        <button
          type="button"
          className="eko-btn"
          onClick={handleExportWhatsApp}
          disabled={exportingWhatsApp}
          data-testid="export-whatsapp"
        >
          {exportingWhatsApp ? "Exporting…" : "Export WhatsApp list (.xlsx)"}
        </button>
      </div>

      <PlanKpis summary={ackSummary.summary} loading={ackSummary.loading} error={ackSummary.error} />

      <div className="eko-ptoolbar">
        <input
          type="search"
          className="eko-search"
          placeholder="Search by goal, partner or ID…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search plans"
        />
        <FilterBar
          filters={filters}
          onChange={setFilters}
          statusCounts={statusCounts}
          businesses={businesses}
          showBusinessFilter={scopeBusinessId === "all"}
        />
      </div>

      {error && <div className="eko-alert eko-alert--error">{error}</div>}

      {loading && plans.length === 0 && (
        <div className="eko-skel-list">
          <div className="eko-skel" />
          <div className="eko-skel" style={{ width: "88%" }} />
          <div className="eko-skel" style={{ width: "94%" }} />
        </div>
      )}

      {!loading && searchedPlans.length === 0 && !error && filters.unacknowledgedOnly && !search && (
        // Per explicit user report 2026-09-15 ("there is no plans visible") —
        // once routine-parked plans (fatigue cap / already achieved) stopped
        // counting as "needs review" (plansRouter.js buildPlanWhere), this
        // Unacknowledged-only default view can now legitimately be empty
        // most of the time: it means nothing needs a human right now, not
        // that the page is broken. Says so plainly, with a real way to see
        // everything else instead of a bare "no plans match."
        <div className="eko-empty eko-empty--caught-up">
          <div className="eko-empty__title">You're all caught up</div>
          <p className="eko-empty__sub">Nothing needs review right now. Every other plan is either already acknowledged, on hold for a routine reason (frequency cap, goal already met), or not yet planned.</p>
          <button type="button" className="eko-btn" onClick={() => setFilters((f) => ({ ...f, unacknowledgedOnly: false }))}>
            Show all plans
          </button>
        </div>
      )}

      {!loading && searchedPlans.length === 0 && !error && (!filters.unacknowledgedOnly || search) && (
        <div className="eko-empty">No plans match this filter.</div>
      )}

      {searchedPlans.length > 0 && (
        <>
          <PlanTable
            plans={searchedPlans}
            selectedPlanId={selectedPlanId}
            onOpen={onOpenPlan}
            onAcknowledge={handleAcknowledge}
            acknowledgingId={acknowledgingId}
          />
          <div className="eko-ptable__count">
            Showing {searchedPlans.length} of {totalCount.toLocaleString()} plan{totalCount !== 1 ? "s" : ""}
            {search ? " (filtered by search)" : ""}
          </div>
        </>
      )}

      {hasMore && (
        <div className="eko-load-more">
          <button
            type="button"
            className="eko-btn"
            onClick={loadMore}
            disabled={loadingMore}
            data-testid="load-more"
          >
            {loadingMore ? "Loading…" : `Load more (${plans.length} of ${totalCount})`}
          </button>
        </div>
      )}
    </div>
  );
}
