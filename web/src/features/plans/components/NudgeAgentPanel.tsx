import React, { useState } from "react";
import type { AgentPlanDetail, DirectiveType, FeedbackScope } from "../types";
import { usePlansViewer } from "../context";
import { useSubmitFeedback } from "../hooks/useSubmitFeedback";
import { useToast } from "./Toast";

const DIRECTIVE_OPTIONS: { value: DirectiveType; label: string; help: string }[] = [
  {
    value: "channel_restriction",
    label: "Channel restriction",
    help: 'e.g. "Don\'t use Call for this partner this month."',
  },
  {
    value: "suppress_contact",
    label: "Suppress contact",
    help: 'e.g. "Don\'t contact this partner this week."',
  },
  {
    value: "priority_change",
    label: "Priority adjustment",
    help: 'e.g. "Prioritize this goal type more aggressively for Gold-tier partners."',
  },
  {
    value: "tone",
    label: "Tone / content correction",
    help: 'e.g. "Tone was too aggressive for this partner tier."',
  },
  { value: "other", label: "Other", help: "Anything else — always available as an escape hatch." },
];

type ScopeOption = { value: FeedbackScope; label: string; needsSegmentKey?: boolean };

type Duration = "this_cycle_only" | "until_changed" | "until_date";

export interface NudgeAgentPanelProps {
  plan: AgentPlanDetail;
  onClose: () => void;
  onSubmitted: () => void;
}

export function NudgeAgentPanel({ plan, onClose, onSubmitted }: NudgeAgentPanelProps) {
  const viewer = usePlansViewer();
  const { phase, error, submit, result } = useSubmitFeedback();
  const { notify } = useToast();

  const [directiveType, setDirectiveType] = useState<DirectiveType>("suppress_contact");
  const [scope, setScope] = useState<FeedbackScope>("plan");
  const [segmentKey, setSegmentKey] = useState("");
  const [duration, setDuration] = useState<Duration>("until_changed");
  const [untilDate, setUntilDate] = useState("");
  const [instruction, setInstruction] = useState("");

  const scopeOptions: ScopeOption[] = [
    { value: "plan", label: "This plan (current version only)" },
    { value: "goal", label: "This goal — all future re-plans" },
    { value: "micro_entrepreneur", label: "This partner — every goal" },
    { value: "segment", label: "A segment (tier/tag) in this business", needsSegmentKey: true },
    ...(viewer.role === "operator"
      ? [{ value: "global" as FeedbackScope, label: "Business-wide (this business)" }]
      : []),
  ];

  const busy = phase === "submitting" || phase === "regenerating";
  const today = new Date().toISOString().slice(0, 10);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!instruction.trim()) return;

    const effective_from = today;
    let effective_until: string | null = null;
    if (duration === "this_cycle_only") effective_until = today;
    if (duration === "until_date") effective_until = untilDate || null;

    const res = await submit({
      business_id: plan.business_id,
      scope,
      agent_plan_id: scope === "plan" ? plan.id : undefined,
      goal_id: scope === "goal" ? plan.goal_id : undefined,
      micro_entrepreneur_id: scope === "micro_entrepreneur" ? plan.micro_entrepreneur_id : undefined,
      segment_key: scope === "segment" ? segmentKey : undefined,
      instruction: instruction.trim(),
      directive_type: directiveType,
      effective_from,
      effective_until,
    });

    if (res) {
      notify(
        res.kind === "sync"
          ? "Feedback applied — the plan has been re-planned."
          : "Feedback submitted — re-planning is running in the background.",
      );
      onSubmitted();
    }
  }

  const selectedDirective = DIRECTIVE_OPTIONS.find((d) => d.value === directiveType)!;

  return (
    <div className="eko-scrim eko-scrim--on" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="eko-sheet" data-testid="nudge-agent-panel">
        <div className="eko-sheet__head">
          <div>
            <h3>Nudge the Agent</h3>
            <div className="eko-sheet__ctx">
              {plan.micro_entrepreneur_name ?? plan.micro_entrepreneur_id}
              {plan.goal_title ? ` · ${plan.goal_title}` : ""}
            </div>
          </div>
          <button type="button" className="eko-sheet__x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="eko-sheet__body">
            <div className="eko-field">
              <label>Feedback type</label>
              <div className="eko-optrow">
                {DIRECTIVE_OPTIONS.map((opt) => (
                  <button
                    type="button"
                    key={opt.value}
                    className={`eko-opt${directiveType === opt.value ? " eko-opt--on" : ""}`}
                    onClick={() => setDirectiveType(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="eko-hint">{selectedDirective.help}</div>
            </div>

            <div className="eko-field">
              <label htmlFor="nudge-scope">Scope</label>
              <select
                id="nudge-scope"
                className="eko-select"
                value={scope}
                onChange={(e) => setScope(e.target.value as FeedbackScope)}
              >
                {scopeOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {scope === "segment" && (
              <div className="eko-field">
                <label htmlFor="nudge-segment">Segment (tier or tag)</label>
                <input
                  id="nudge-segment"
                  className="eko-inp"
                  value={segmentKey}
                  onChange={(e) => setSegmentKey(e.target.value)}
                  placeholder="e.g. Gold"
                  required
                />
              </div>
            )}

            <div className="eko-field">
              <label>Duration</label>
              <div className="eko-optrow">
                <button
                  type="button"
                  className={`eko-opt${duration === "this_cycle_only" ? " eko-opt--on" : ""}`}
                  onClick={() => setDuration("this_cycle_only")}
                >
                  This cycle only
                </button>
                <button
                  type="button"
                  className={`eko-opt${duration === "until_changed" ? " eko-opt--on" : ""}`}
                  onClick={() => setDuration("until_changed")}
                >
                  Until changed
                </button>
                <button
                  type="button"
                  className={`eko-opt${duration === "until_date" ? " eko-opt--on" : ""}`}
                  onClick={() => setDuration("until_date")}
                >
                  Until date
                </button>
              </div>
              {duration === "until_date" && (
                <input
                  type="date"
                  className="eko-inp"
                  style={{ marginTop: 8 }}
                  min={today}
                  value={untilDate}
                  onChange={(e) => setUntilDate(e.target.value)}
                  required
                />
              )}
            </div>

            <div className="eko-field">
              <label htmlFor="nudge-instruction">Instruction / reason</label>
              <textarea
                id="nudge-instruction"
                rows={4}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder={selectedDirective.help}
                required
              />
              <div className="eko-hint">
                This is what the agent's rationale will cite back to future reviewers.
              </div>
            </div>

            {phase === "regenerating" && (
              <div className="eko-regen">
                <div className="eko-regen__spin" />
                <div>
                  <div className="eko-regen__title">Agent is re-planning…</div>
                  <div className="eko-regen__sub">
                    Applying your feedback across the affected plans.
                  </div>
                </div>
              </div>
            )}

            {phase === "done" && result?.kind === "sync" && (
              <div className="eko-alert eko-alert--success">
                Applied — the plan is now v{result.regenerated_plan.version} (
                {result.regenerated_plan.status}).
              </div>
            )}
            {phase === "done" && result?.kind === "async" && (
              <div className="eko-alert eko-alert--success">
                Re-planning finished for the affected goals.
              </div>
            )}
            {phase === "error" && error && (
              <div className="eko-alert eko-alert--error">{error}</div>
            )}
          </div>

          <div className="eko-sheet__foot">
            <button type="button" className="eko-btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className="eko-btn eko-btn--primary"
              disabled={busy || !instruction.trim() || (scope === "segment" && !segmentKey.trim())}
              data-testid="submit-feedback"
            >
              {busy ? "Submitting…" : "Submit feedback"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
