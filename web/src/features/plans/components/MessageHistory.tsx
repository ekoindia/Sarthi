import React, { useState } from "react";
import { getAgentPlan } from "../api";
import type { AgentPlanDetail, AgentPlanSummary, Nudge } from "../types";
import { formatDate, formatDateTime } from "../formatters";
import { ChannelBadge } from "./Badges";

// Per explicit user request 2026-09-15 ("no one can find messages
// changing... this message will be sent and this was the previous
// message"): every message row now says plainly, in its own words, whether
// it's still pending (a real future scheduled_for date), already went out
// (a real sent_at timestamp), or failed — not just a version number and a
// last-planned date, which told you WHEN the agent decided the content but
// not whether it actually reached anyone yet.
function sendStatusLine(n: Nudge): { text: string; tone: "sent" | "failed" | "pending" | "withheld" } {
  if (n.status === "sent") return { text: `Sent · ${formatDateTime(n.sent_at || "")}`, tone: "sent" };
  if (n.status === "send_failed") {
    return { text: `Failed to send · ${formatDateTime(n.sent_at || "")}${n.send_error ? ` — ${n.send_error}` : ""}`, tone: "failed" };
  }
  if (n.status === "withheld") return { text: "Withheld — not sent", tone: "withheld" };
  return { text: `Will be sent · ${formatDate(n.scheduled_for)}`, tone: "pending" };
}

export interface MessageHistoryProps {
  /** The current, live plan — already fully loaded, so its real message(s) need no fetch. */
  plan: AgentPlanDetail;
  /** Every prior version of this same Goal's plan, most-recent-first (GET /agent-plans/{id}/versions). */
  versions: AgentPlanSummary[];
  versionsLoading: boolean;
}

/**
 * The real message text this Goal's plan actually carried, version by
 * version — not just current-vs-previous (VersionDiff, above), but the
 * whole real evolution: what changed each time the agent re-planned. Each
 * historical version is its own real `agent_plan` row (its `id` is
 * per-version, not shared with the current one — see `previousVersion.id`
 * fix in VersionDiff.tsx's real bug this sibling feature exposed), so its
 * real nudge text is fetched lazily on expand rather than N-at-once.
 */
export function MessageHistory({ plan, versions, versionsLoading }: MessageHistoryProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, AgentPlanDetail>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

  if (versions.length === 0 && !versionsLoading) return null;

  async function toggle(v: AgentPlanSummary) {
    if (expandedId === v.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(v.id);
    if (!detailCache[v.id]) {
      setLoadingId(v.id);
      try {
        const detail = await getAgentPlan(v.id);
        setDetailCache((prev) => ({ ...prev, [v.id]: detail }));
      } finally {
        setLoadingId(null);
      }
    }
  }

  return (
    <div className="eko-panel" style={{ marginBottom: 14 }}>
      <div className="eko-panel__head">
        <h3>Message history</h3>
      </div>
      <p className="eko-panel__sub">
        Whether this partner's message is still pending, already sent, or failed — plus every earlier version, so
        you can see exactly what changed each time the agent re-planned.
      </p>

      <div className="eko-mh-row eko-mh-row--current">
        <div className="eko-mh-row__head">
          <span className="eko-mh-v">v{plan.version} · current</span>
          <ChannelBadge channel={plan.recommended_channel} />
          <span className="eko-mh-date">{formatDateTime(plan.last_planned_at)}</span>
        </div>
        <div className="eko-mh-body">
          {plan.nudges.length === 0 ? (
            <div className="eko-muted">No message — {plan.rationale}</div>
          ) : (
            plan.nudges.map((n) => {
              const status = sendStatusLine(n);
              return (
                <div key={n.id} className="eko-mh-msg-block">
                  <div className={`eko-mh-sendstatus eko-mh-sendstatus--${status.tone}`}>{status.text}</div>
                  <div className="eko-mh-msg">{n.what}</div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {versionsLoading && <div className="eko-skel" style={{ height: 48, marginTop: 8 }} />}

      {versions.map((v) => {
        const isOpen = expandedId === v.id;
        const detail = detailCache[v.id];
        return (
          <div key={v.id} className="eko-mh-row">
            <button
              type="button"
              className="eko-mh-row__head eko-mh-row__head--btn"
              onClick={() => toggle(v)}
              aria-expanded={isOpen}
            >
              <span className={`eko-mh-chevron${isOpen ? " eko-mh-chevron--open" : ""}`}>›</span>
              <span className="eko-mh-v">v{v.version}</span>
              <ChannelBadge channel={v.recommended_channel} />
              <span className="eko-mh-date">{formatDateTime(v.last_planned_at)}</span>
            </button>
            {isOpen && (
              <div className="eko-mh-body">
                {loadingId === v.id && <div className="eko-skel" style={{ height: 40 }} />}
                {detail && detail.nudges.length === 0 && <div className="eko-muted">No message — {detail.rationale}</div>}
                {detail &&
                  detail.nudges.map((n) => {
                    const status = sendStatusLine(n);
                    return (
                      <div key={n.id} className="eko-mh-msg-block">
                        <div className={`eko-mh-sendstatus eko-mh-sendstatus--${status.tone}`}>{status.text}</div>
                        <div className="eko-mh-msg">{n.what}</div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
