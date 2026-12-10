import React from "react";
import type { PlanAckSummary } from "../hooks/usePlanAckSummary";

// Replaces the earlier 5-card status breakdown (Total/Running/Parked/Failed/
// Verified) — that status split is still available via the "Plan status"
// filter chips below (each already shows its own live count), so repeating
// it here was redundant. What wasn't visible anywhere on this page: how
// many plans are actually acknowledged vs. still waiting, and how many
// nudges have genuinely gone out — the three numbers asked for. All three
// come from the same real dashboard overview endpoint the main Dashboard's
// own KPI tiles read (usePlanAckSummary), not a second independently-
// computed count that could drift from it.
export function PlanKpis({
  summary,
  loading,
  error,
}: {
  summary: PlanAckSummary | null;
  loading?: boolean;
  error?: boolean;
}) {
  const items: { label: string; value: number | null; tone: string; sub: string }[] = [
    { label: "Total Plans", value: summary?.totalPlans ?? null, tone: "total", sub: "All time" },
    { label: "Acknowledged", value: summary?.acknowledged ?? null, tone: "verified", sub: "Reviewed by a human" },
    { label: "Unacknowledged", value: summary?.unacknowledged ?? null, tone: "parked", sub: "Still need a look" },
    {
      label: "Nudges Sent",
      value: summary?.nudgesSent ?? null,
      tone: "running",
      // All-time, not "today" — the Dashboard's "Partners messaged today" is a
      // different, narrower window and the two will often legitimately
      // differ (e.g. all of today's real sends were actually yesterday's).
      sub: "All time — a real message that went out",
    },
  ];

  if (loading) {
    return (
      <div className="eko-kpis eko-kpis--4">
        {items.map((it) => (
          <div className={`eko-kpi eko-kpi--tone-${it.tone} eko-kpi--skel`} key={it.label}>
            <div className="eko-kpi__lbl">{it.label}</div>
            <div className="eko-kpi__skelbar" />
            <div className="eko-kpi__sub">{it.sub}</div>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="eko-kpi-error">
        Couldn't load the plan totals right now — the rest of the queue below is still live.
      </div>
    );
  }

  return (
    <div className="eko-kpis eko-kpis--4">
      {items.map((it) => (
        <div className={`eko-kpi eko-kpi--tone-${it.tone}`} key={it.label}>
          <div className="eko-kpi__lbl">{it.label}</div>
          <div className="eko-kpi__val">{it.value != null ? it.value.toLocaleString() : "—"}</div>
          <div className="eko-kpi__sub">{it.sub}</div>
        </div>
      ))}
    </div>
  );
}
