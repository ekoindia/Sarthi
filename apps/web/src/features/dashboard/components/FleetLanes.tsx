import React, { useMemo } from 'react';
import type { AgentMapCell, AgentMapState } from '../types';

// nos.html's "Lanes" fleet-map rendering: one row per agent type, each a
// full-width stacked bar of the real state proportions. Best for "which
// type is unhealthy" — rows sort by failed+blocked first, same as the
// prototype ("Rows sort by failed + blocked descending").

const STATE_ORDER: AgentMapState[] = ['running', 'queued', 'idle', 'waiting', 'blocked', 'paused', 'failed'];

function tokenColor(token: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || '#999';
}

function stateColor(state: AgentMapState): string {
  const map: Record<AgentMapState, string> = {
    idle: '--efd-verified-fg',
    running: '--efd-running-fg',
    queued: '--efd-running-line',
    waiting: '--efd-parked-fg',
    blocked: '--efd-failed-fg',
    paused: '--efd-ink-mute',
    failed: '--efd-failed-fg',
  };
  return tokenColor(map[state]);
}

export function FleetLanes({ cells }: { cells: AgentMapCell[] }) {
  const lanes = useMemo(() => {
    const byType = new Map<string, Record<string, number>>();
    for (const cell of cells) {
      const counts = byType.get(cell.agent_type) ?? {};
      counts[cell.state] = (counts[cell.state] ?? 0) + 1;
      byType.set(cell.agent_type, counts);
    }
    return Array.from(byType.entries())
      .map(([type, counts]) => {
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        const unhealthy = (counts.failed ?? 0) + (counts.blocked ?? 0);
        return { type, counts, total, unhealthy };
      })
      .sort((a, b) => b.unhealthy - a.unhealthy);
  }, [cells]);

  if (lanes.length === 0) return null;

  return (
    <div style={{ padding: '8px 16px 14px' }}>
      {lanes.map((lane) => (
        <div
          key={lane.type}
          style={{
            display: 'grid',
            gridTemplateColumns: '150px 1fr 108px',
            gap: 12,
            alignItems: 'center',
            padding: '7px 0',
            borderBottom: '1px solid var(--efd-line)',
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {lane.type}
            <small className="efd-mono" style={{ fontSize: 10, color: 'var(--efd-ink-mute)', fontWeight: 600 }}>
              {lane.total.toLocaleString()} instances
            </small>
          </div>
          <div
            style={{
              display: 'flex',
              height: 16,
              borderRadius: 4,
              overflow: 'hidden',
              background: 'var(--efd-surface-2)',
              boxShadow: 'inset 0 0 0 1px var(--efd-line)',
            }}
          >
            {STATE_ORDER.filter((s) => lane.counts[s]).map((s) => (
              <div
                key={s}
                title={`${s}: ${lane.counts[s]}`}
                style={{
                  height: '100%',
                  width: `${(lane.counts[s] / lane.total) * 100}%`,
                  background: stateColor(s),
                }}
              />
            ))}
          </div>
          <div className="efd-mono" style={{ textAlign: 'right', fontSize: 11.5, color: 'var(--efd-ink-mute)' }}>
            {lane.unhealthy > 0 ? (
              <span style={{ color: 'var(--efd-failed-fg)', fontWeight: 600 }}>{lane.unhealthy.toLocaleString()} down</span>
            ) : (
              <span style={{ color: 'var(--efd-ink)', fontWeight: 600 }}>all healthy</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
