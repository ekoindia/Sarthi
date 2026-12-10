import React from "react";
import type { PaceStatus } from "../types";
import { clampPct, formatUnitValue } from "../formatters";
import { GoalTypeTag, PaceBadge } from "./Badges";
import type { GoalType } from "../types";

export interface GoalProgressProps {
  title: string;
  goalType: GoalType;
  progressValue: number;
  targetValue: number;
  unit?: string;
  pace: PaceStatus;
  periodLabel?: string;
  compact?: boolean;
}

export function GoalProgress({
  title,
  goalType,
  progressValue,
  targetValue,
  unit,
  pace,
  periodLabel,
  compact,
}: GoalProgressProps) {
  const pct = targetValue > 0 ? clampPct((progressValue / targetValue) * 100) : 0;

  return (
    <div className={`eko-goal-progress${compact ? " eko-goal-progress--compact" : ""}`}>
      <div className="eko-goal-progress__top">
        <span className="eko-goal-progress__name">
          <GoalTypeTag goalType={goalType} />
          <span>{title}</span>
        </span>
        <PaceBadge pace={pace} />
      </div>
      <div className="eko-track">
        <i className={`eko-track__fill eko-track__fill--${pace}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="eko-goal-progress__foot">
        <span>
          {formatUnitValue(progressValue, unit)} / {formatUnitValue(targetValue, unit)} ({pct}%)
        </span>
        {periodLabel && <span>{periodLabel}</span>}
      </div>
    </div>
  );
}
