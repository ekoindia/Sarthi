import React from 'react';

// The real hand-off chain between your four live agent types — not a
// generic diagram, the actual data relationship:
//   Goal Planner produces an Agent Plan for every active Goal
//     → CSP Focus Agent — the main CSP-level agent (agent/focusPlanner.js
//       calls itself exactly that) — picks ONE of a CSP's plans to actually
//       act on
//       → Nudge Sender sends that plan's message
//   Insights Agent reviews outcomes and hands its findings back to the CSP
//   Focus Agent, not straight to Goal Planner — applyInsightAdjustments()
//   lives in focusPlanner.js, and IT is what decides which recommendations
//   to apply and triggers the Goal Planner to re-plan with them. The CSP
//   Focus Agent is the one thing every stage answers to.
// Counts are real (from the same agent-map/overview data the hive map and
// signal tiles use). Each node's dot pulses independently, based on THAT
// type's own real activity (from the hive map's per-type state) — not one
// shared flag across all four, since "Goal Planner wrote a plan a moment
// ago" says nothing about whether Nudge Sender is doing anything right now.
// A dot with nothing currently running for its type simply stays still.

export interface FlowStage {
  key: string;
  label: string;
  count: number;
  active: boolean;
}

export function AgentFlowDiagram({
  goalPlanner,
  focusAgent,
  nudgeSender,
  insightsAgent,
  goalPlannerActive,
  focusAgentActive,
  nudgeSenderActive,
  insightsAgentActive,
}: {
  goalPlanner: number;
  focusAgent: number;
  nudgeSender: number;
  insightsAgent: number;
  goalPlannerActive: boolean;
  focusAgentActive: boolean;
  nudgeSenderActive: boolean;
  insightsAgentActive: boolean;
}) {
  const W = 900;
  const H = 220;
  const boxW = 168;
  const boxH = 64;
  const y = 60;
  const xs = [30, 280, 530, 780 - (780 + boxW - W > 0 ? 780 + boxW - W : 0)];
  // Clamp so the last box never overflows the viewBox regardless of W.
  const lastX = Math.min(xs[3], W - boxW - 10);

  const nodes = [
    { x: xs[0], label: 'Goal Planner', sub: 'agent_plan', count: goalPlanner, key: 'planner', active: goalPlannerActive },
    { x: xs[1], label: 'CSP Focus Agent', sub: 'csp_focus_plan', count: focusAgent, key: 'focus', active: focusAgentActive },
    { x: xs[2], label: 'Nudge Sender', sub: 'nudge', count: nudgeSender, key: 'sender', active: nudgeSenderActive },
    { x: lastX, label: 'Insights Agent', sub: 'agent_insight_run', count: insightsAgent, key: 'insights', active: insightsAgentActive },
  ];

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', height: 'auto', display: 'block' }}
      role="img"
      aria-label="Agent hand-off flow: Goal Planner produces plans, CSP Focus Agent — the main CSP-level agent — picks one per partner, Nudge Sender sends it, Insights Agent reviews outcomes and hands findings back to the CSP Focus Agent, which decides what to apply and updates the plan."
    >
      <defs>
        <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="var(--efd-ink-mute)" />
        </marker>
      </defs>

      {/* main forward chain */}
      {[0, 1, 2].map((i) => (
        <line
          key={i}
          x1={nodes[i].x + boxW}
          y1={y + boxH / 2}
          x2={nodes[i + 1].x}
          y2={y + boxH / 2}
          stroke="var(--efd-ink-mute)"
          strokeWidth={1.4}
          markerEnd="url(#flow-arrow)"
        />
      ))}

      {/* feedback loop: Insights -> CSP Focus Agent (not Goal Planner —
          applyInsightAdjustments(), which decides what to apply and
          triggers the re-plan, lives in focusPlanner.js, the same module
          that owns the routine focus pick). */}
      <path
        d={`M ${nodes[3].x + boxW / 2} ${y + boxH} C ${nodes[3].x + boxW / 2} ${y + boxH + 70}, ${nodes[1].x + boxW / 2} ${y + boxH + 70}, ${nodes[1].x + boxW / 2} ${y + boxH}`}
        fill="none"
        stroke="var(--efd-brand)"
        strokeWidth={1.4}
        strokeDasharray="4 3"
        markerEnd="url(#flow-arrow)"
      />
      {/* A plain <text> here would render mid-air with no background —
          against the dashed curve, which crosses this exact height on its
          way to the peak, the line visibly cuts through the letters like a
          strikethrough. The rect masks that intersection. */}
      <rect
        x={(nodes[1].x + nodes[3].x) / 2 + boxW / 2 - 150}
        y={y + boxH + 48}
        width={300}
        height={16}
        fill="var(--efd-surface)"
      />
      <text
        x={(nodes[1].x + nodes[3].x) / 2 + boxW / 2}
        y={y + boxH + 56}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize="11"
        fill="var(--efd-brand)"
      >
        hands findings back to CSP Focus Agent, which updates the plan
      </text>

      {nodes.map((n) => (
        <g key={n.key} transform={`translate(${n.x}, ${y})`}>
          <rect
            width={boxW}
            height={boxH}
            rx={10}
            fill="var(--efd-surface)"
            stroke="var(--efd-line)"
            strokeWidth={1}
          />
          <circle
            cx={16}
            cy={16}
            r={4}
            fill={n.active ? 'var(--efd-running-fg)' : 'var(--efd-verified-fg)'}
            className={n.active ? 'efd-flow-pulse' : undefined}
          />
          <text x={28} y={21} fontSize="12.5" fontWeight={600} fill="var(--efd-ink)">
            {n.label}
          </text>
          <text x={16} y={40} fontSize="10.5" fill="var(--efd-ink-mute)" fontFamily="var(--efd-mono, monospace)">
            {n.sub}
          </text>
          <text x={16} y={56} fontSize="15" fontWeight={700} fill="var(--efd-ink)" fontFamily="var(--efd-mono, monospace)">
            {n.count.toLocaleString()}
          </text>
        </g>
      ))}
    </svg>
  );
}
