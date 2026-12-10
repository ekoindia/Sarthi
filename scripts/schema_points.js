'use strict';

// The plain-words explanation under each picture of the schema document. Each point names the link it explains as "child.column → parent"; the generators check
// that every one of those links really is a foreign key in the database, so a point can never describe something that is not there.

module.exports = {
  partners: {
    intro: [
      'Read the picture from the top: a business has CSPs and products; each CSP has one goal per product; each goal has plans; each plan makes messages.',
    ],
    points: [
      { link: 'micro_entrepreneur.business_id → business', text: 'Every CSP belongs to one business (SBI Kiosk). One business has many CSPs (about 540), each CSP belongs to exactly one business. The CSP\'s bank code (for example 1A850143) is kept in external_ref and is unique inside the business.' },
      { link: 'product_activity.business_id → business', text: 'The list of things a CSP can be asked to do (APY, PMJJBY, PMSBY, PMJDY, Login Days) belongs to the business too. kind says whether it is a product or an activity.' },
      { link: 'goal.micro_entrepreneur_id → micro_entrepreneur', text: 'A goal is what one CSP is asked to do this month. One CSP has many goals (one per product), each goal belongs to one CSP.' },
      { link: 'goal.product_activity_id → product_activity', text: 'The same goal also points at the product it is about. So a goal is the meeting point of a CSP and a product: "Sunita, PMSBY, target 3, done 1". One product has goals for many CSPs.' },
      { link: 'agent_plan.goal_id → goal', text: 'The planner makes a plan for each goal: which channel to use and why. A goal has many plans over time (each re-plan is a new version), and only the latest one is current (superseded_by empty).' },
      { link: 'agent_plan.micro_entrepreneur_id → micro_entrepreneur', text: 'The plan also keeps the CSP it is for, so "all plans of this CSP" is one lookup without going through goal.' },
      { link: 'nudge.agent_plan_id → agent_plan', text: 'A message (nudge) is made by one plan: the plan is the reason behind the message. One plan can make several messages (WhatsApp and email).' },
      { link: 'nudge.goal_id → goal', text: 'The message also records the goal it pushes, and the CSP it goes to, so the sender and the screens can find it directly. Status moves planned → handed to the sender → sent, or withheld / failed.' },
    ],
    join: 'To list one CSP with its goal, product, plan and message you join five tables, so you need four join conditions: m.id = g.micro_entrepreneur_id, pa.id = g.product_activity_id, p.goal_id = g.id, n.agent_plan_id = p.id. Each condition is a foreign key meeting the primary key it points at.',
  },
  hierarchy: {
    intro: [
      'Read the picture from the left: a CSP sits somewhere in the tree; an instruction is saved once and handed down the tree; each agent in the tree remembers what it received.',
    ],
    points: [
      { link: 'csp_org.micro_entrepreneur_id → micro_entrepreneur', text: 'csp_org is the address book of the tree: one row per CSP saying where it sits. Its key is the business plus the CSP code, so there is exactly one row per CSP.' },
      { link: 'csp_org.circle_id → org_node', text: 'Each of circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id (and district and state) points at one box of the tree. That is how TARA knows the LHO, RBO, branch, AO, RM and DC above one CSP. Many CSPs share the same box.' },
      { link: 'org_node.parent_id → org_node', text: 'The tree itself: a node points at its parent node (a branch at its RBO, an RBO at its circle). The top has no parent. This table points at itself, which is how one table holds a whole tree.' },
      { link: 'agent_input.node_id → org_node', text: 'Every node is an agent. agent_input says which agent received which instruction, and note says in words what that agent does with it (its own part, in its own numbers).' },
      { link: 'agent_input.context_item_id → context_item', text: 'context_item is the instruction (or campaign, or bank directive) itself, saved once. An instruction reaches many agents and an agent holds many instructions, so this is a many-to-many and agent_input is the bridge table in the middle (like BookAuthor). The pair (instruction, agent) is unique.' },
      { link: 'context_item.scope_node_id → org_node', text: 'Where the instruction was given: at a circle, an RBO, a branch... Everything below that node receives it. Given at one CSP instead, scope_node_id is empty and the CSP code is used.' },
    ],
    join: 'To find every instruction that reaches one CSP: csp_org gives the boxes above it; org_node gives their names; agent_input gives what each box received; context_item gives the instruction text. Four tables, three conditions.',
  },
  campaign: {
    intro: [
      'Read the picture from the left: a campaign has days; a day has calls, one per CSP; each call is to one CSP. There is no separate table for a "login day": an AI-calling day is simply a day of a campaign.',
    ],
    points: [
      { link: 'campaign_day.campaign_id → campaign', text: 'A campaign is a push on some schemes for one circle over a few days. Each of its days is one row of campaign_day, whose key is the campaign and the date. The same row holds how the day went against the targets (CSPs reached, how many met every target), rewritten each morning from the bank data, and, if the campaign phones CSPs that day, the status of the AI calls (call_status: scheduled, calling, done, cancelled). Delete the campaign and its days go with it.' },
      { link: 'campaign_call.day_id → campaign_day', text: 'The AI-calling day plans one call per CSP: the phone number, whether it was handed to the voice platform, and what the platform sent back. The pair (day, CSP) is unique, so nobody is called twice for the same day. Delete a day and its calls go with it.' },
      { link: 'campaign_call.micro_entrepreneur_id → micro_entrepreneur', text: 'Each call is to one CSP, and one CSP receives many calls over time. So micro_entrepreneur and campaign_day are linked many-to-many through campaign_call, which is the bridge table of this picture (like BookAuthor).' },
      { link: 'campaign_call_question.call_row_id → campaign_call', text: 'During a call the voice AI may ask TARA a question about that CSP; each question and the answer given is saved against the call it was asked in. Delete the call and its questions go with it.' },
    ],
    join: 'To follow a campaign down to each call: campaign → campaign_day (c.id = d.campaign_id) → campaign_call (d.id = l.day_id) → micro_entrepreneur (m.id = l.micro_entrepreneur_id). Four tables, three conditions. A Login Day made on its own is just a campaign (kind login_day) with one day.',
  },
};
