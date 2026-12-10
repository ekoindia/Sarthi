import { apiRequest } from '../../entities/api/http';
import type { AgentPlanSummary } from '../types';

/**
 * The single Agent Plan write action this feature needs (api-contract §7.4).
 * Full plan detail / version diff / nudge-the-agent live on the Agent Plan
 * Review surfaces owned by a different track — this dashboard only needs
 * "acknowledge", since functional-spec §7.1 states the dashboard is itself an
 * operational surface for "what still needs acknowledgment," not just a link
 * out to it.
 */
export function acknowledgeAgentPlan(id: string): Promise<AgentPlanSummary> {
  return apiRequest(`/agent-plans/${id}/acknowledge`, { method: 'POST', body: {} });
}
