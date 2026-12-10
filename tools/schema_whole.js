'use strict';

// The tables and links of the single ER diagram of the whole core (used by the HTML and the Markdown documents).
// Every link here is checked against the real database when the documents are made.

module.exports = {
  boxes: {
    product_activity: { x: 30, y: 30, cols: ['id', 'business_id', 'name', 'kind'] },
    goal: { x: 30, y: 230, cols: ['id', 'micro_entrepreneur_id', 'product_activity_id', 'title', 'target_value', 'progress_value'] },
    agent_plan: { x: 30, y: 470, cols: ['id', 'goal_id', 'micro_entrepreneur_id', 'status', 'rationale'] },
    nudge: { x: 30, y: 680, cols: ['id', 'agent_plan_id', 'goal_id', 'micro_entrepreneur_id', 'channel', 'what', 'status'] },

    business: { x: 340, y: 30, cols: ['id', 'name', 'status'] },
    micro_entrepreneur: { x: 340, y: 230, cols: ['id', 'business_id', 'external_ref', 'full_name', 'phone_e164', 'rm_name'] },
    csp_org: { x: 340, y: 470, cols: ['business_id', 'csp_code', 'micro_entrepreneur_id', 'circle_id', 'rbo_id', 'branch_id', 'rm_id'] },

    campaign_call: { x: 650, y: 230, cols: ['id', 'day_id', 'micro_entrepreneur_id', 'csp_code', 'status', 'result'] },
    campaign_call_question: { x: 650, y: 420, cols: ['id', 'call_row_id', 'question', 'answer'] },
    org_node: { x: 650, y: 640, cols: ['id', 'business_id', 'parent_id', 'level', 'name'] },

    campaign: { x: 960, y: 30, cols: ['id', 'business_id', 'name', 'circle', 'status', 'kind'] },
    campaign_day: { x: 960, y: 230, cols: ['id', 'campaign_id', 'date', 'csps', 'met_all', 'call_status', 'call_text'] },
    context_item: { x: 960, y: 640, cols: ['id', 'scope_node_id', 'kind', 'payload'] },
    agent_input: { x: 960, y: 830, cols: ['id', 'context_item_id', 'node_id', 'note'] },

    workspace_session: { x: 340, y: 1030, cols: ['id', 'business_id', 'title'] },
    workspace_run: { x: 650, y: 1030, cols: ['id', 'session_id', 'status'] },
    workspace_step: { x: 960, y: 1030, cols: ['id', 'run_id', 'kind', 'title'] },
    workspace_message: { x: 340, y: 1170, cols: ['id', 'session_id', 'role', 'text'] },
  },
  // one link per relationship (the others are in the table of section 1)
  links: [
    ['micro_entrepreneur', 'business_id', 'business'], ['product_activity', 'business_id', 'business'], ['campaign', 'business_id', 'business'],
    ['goal', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['goal', 'product_activity_id', 'product_activity'],
    ['agent_plan', 'goal_id', 'goal'], ['nudge', 'agent_plan_id', 'agent_plan'],
    ['csp_org', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['csp_org', 'circle_id', 'org_node'], ['org_node', 'parent_id', 'org_node'],
    ['context_item', 'scope_node_id', 'org_node'], ['agent_input', 'node_id', 'org_node'], ['agent_input', 'context_item_id', 'context_item'],
    ['campaign_day', 'campaign_id', 'campaign'], ['campaign_call', 'day_id', 'campaign_day'], ['campaign_call', 'micro_entrepreneur_id', 'micro_entrepreneur'],
    ['campaign_call_question', 'call_row_id', 'campaign_call'],
    ['workspace_run', 'session_id', 'workspace_session'], ['workspace_step', 'run_id', 'workspace_run'], ['workspace_message', 'session_id', 'workspace_session'],
  ],
};
