import React, { useState } from "react";
import "./plans.css";
import type { BusinessRef, PlansViewerContext } from "./types";
import { PlansViewerProvider } from "./context";
import { ToastProvider } from "./components/Toast";
import { ReviewQueue } from "./components/ReviewQueue";
import { PlanDetail } from "./components/PlanDetail";
import { ThreePaneLayout } from "../../shell/ThreePaneLayout";

export interface PlansAppProps {
  viewer: PlansViewerContext;
  /** Businesses the viewer's business-switcher can pick from — supplied by the host shell. */
  businesses?: BusinessRef[];
  /** Deep-link into a specific plan on first mount (e.g. from a dashboard drill-down). */
  initialPlanId?: string | null;
}

/**
 * Top-level entry point for the Agent Plan Review & Nudge-Adjustment surface
 * (product-ia.md §4.2 items 4-6, the "★ hero surface"). Self-contained: wire this
 * component into a host route/shell and pass the current viewer + business list.
 *
 * Rendered as the three-panel inbox (docs/product/changes/DESIGN-CHANGE.md §5/§6.3, ask #1):
 * combined with the global rail from `AppFrame` the full surface is
 * `[rail] [plan list] [reading pane]`. Selecting a row fills the reading pane in
 * place — the list stays mounted, so an operator triaging plans never loses their
 * place (unlike the old full-page nav to `/plans/:planId`).
 */
export function PlansApp({ viewer, businesses, initialPlanId }: PlansAppProps) {
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(initialPlanId ?? null);

  const scopeBusinessId = viewer.role === "business_admin" ? viewer.businessId ?? "all" : "all";

  return (
    <PlansViewerProvider value={viewer}>
      <ToastProvider>
        <div className="eko-plans">
          <ThreePaneLayout
            activePane={selectedPlanId ? "reading" : "list"}
            list={
              <ReviewQueue
                scopeBusinessId={scopeBusinessId}
                businesses={businesses}
                selectedPlanId={selectedPlanId}
                onOpenPlan={setSelectedPlanId}
              />
            }
            reading={
              selectedPlanId ? (
                <PlanDetail
                  key={selectedPlanId}
                  planId={selectedPlanId}
                  onBack={() => setSelectedPlanId(null)}
                />
              ) : (
                <div className="eko-read-empty" data-testid="plan-reading-empty">
                  <h3>Select a plan to review</h3>
                  <p>
                    Pick a plan from the list to see the agent's full reasoning, nudge
                    sequence and feedback trail here — without losing your place.
                  </p>
                </div>
              )
            }
          />
        </div>
      </ToastProvider>
    </PlansViewerProvider>
  );
}
