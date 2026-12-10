import { useCallback, useEffect, useState } from "react";
import { acknowledgePlan, approveGuardrail, getAgentPlan, getAgentPlanVersions } from "../api";
import { AgentPlanDetail, AgentPlanSummary, ApiError } from "../types";

export interface UseAgentPlanDetailState {
  plan: AgentPlanDetail | null;
  loading: boolean;
  error: string | null;
  acknowledging: boolean;
  approving: boolean;
  versions: AgentPlanSummary[];
  versionsLoading: boolean;
  reload: () => void;
  acknowledge: () => Promise<void>;
  guardrailApprove: (note?: string) => Promise<void>;
}

/**
 * Drives the Plan Detail workspace (functional-spec §6.2 step 3, §6.5, §6.6):
 * full reasoning, acknowledge, and guardrail-approval actions for one AgentPlan.
 */
export function useAgentPlanDetail(planId: string | null): UseAgentPlanDetailState {
  const [plan, setPlan] = useState<AgentPlanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acknowledging, setAcknowledging] = useState(false);
  const [approving, setApproving] = useState(false);
  const [versions, setVersions] = useState<AgentPlanSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const load = useCallback(async () => {
    if (!planId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await getAgentPlan(planId);
      setPlan(detail);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load this plan.");
    } finally {
      setLoading(false);
    }
  }, [planId]);

  const loadVersions = useCallback(async () => {
    if (!planId) return;
    setVersionsLoading(true);
    try {
      const page = await getAgentPlanVersions(planId);
      setVersions(page.data);
    } catch {
      // Version history is supplementary — a failure here doesn't block the primary view.
      setVersions([]);
    } finally {
      setVersionsLoading(false);
    }
  }, [planId]);

  useEffect(() => {
    load();
    loadVersions();
  }, [load, loadVersions]);

  const acknowledge = useCallback(async () => {
    if (!planId) return;
    setAcknowledging(true);
    setError(null);
    try {
      const updated = await acknowledgePlan(planId);
      setPlan(updated);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Plan changed since this view was opened — refetch the current version.
        await load();
        setError("This plan changed since you opened it — showing the latest version.");
      } else {
        setError(e instanceof ApiError ? e.message : "Could not acknowledge this plan.");
      }
    } finally {
      setAcknowledging(false);
    }
  }, [planId, load]);

  const guardrailApprove = useCallback(
    async (note?: string) => {
      if (!planId) return;
      setApproving(true);
      setError(null);
      try {
        const updated = await approveGuardrail(planId, note);
        setPlan(updated);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not approve this Call nudge.");
      } finally {
        setApproving(false);
      }
    },
    [planId]
  );

  return {
    plan,
    loading,
    error,
    acknowledging,
    approving,
    versions,
    versionsLoading,
    reload: () => {
      load();
      loadVersions();
    },
    acknowledge,
    guardrailApprove,
  };
}
