import { useCallback, useEffect, useState } from "react";
import { listAgentFeedback } from "../api";
import { AgentFeedback, ApiError } from "../types";

export interface UseAgentFeedbackTrailState {
  items: AgentFeedback[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Loads the full steering history for a Goal (all scopes that could have touched it:
 * this plan, this goal, and this ME) so Plan Detail can show every directive a
 * reviewer has ever given the agent for this ME×Goal, not just what's currently
 * applied — closing the loop required by functional-spec §6.3/PRD §5.4.
 */
export function useAgentFeedbackTrail(
  businessId: string | null,
  goalId: string | null,
  microEntrepreneurId: string | null
): UseAgentFeedbackTrailState {
  const [items, setItems] = useState<AgentFeedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!businessId || !goalId) return;
    setLoading(true);
    setError(null);
    try {
      const [byGoal, byMe] = await Promise.all([
        listAgentFeedback({ businessId, goalId, limit: 50 }),
        microEntrepreneurId
          ? listAgentFeedback({ businessId, microEntrepreneurId, limit: 50 })
          : Promise.resolve({ data: [], page: { limit: 0, next_cursor: null, total_count: 0 } }),
      ]);
      const merged = new Map<string, AgentFeedback>();
      [...byGoal.data, ...byMe.data].forEach((fb) => merged.set(fb.id, fb));
      const sorted = [...merged.values()].sort((a, b) =>
        (b.created_at ?? b.effective_from).localeCompare(a.created_at ?? a.effective_from)
      );
      setItems(sorted);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load feedback history.");
    } finally {
      setLoading(false);
    }
  }, [businessId, goalId, microEntrepreneurId]);

  useEffect(() => {
    load();
  }, [load]);

  return { items, loading, error, reload: load };
}
