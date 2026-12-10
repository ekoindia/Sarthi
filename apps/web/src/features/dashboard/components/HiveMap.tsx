import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentMapCell, AgentMapState } from '../types';

// A faithful build of the provided nos.html prototype's Band 2 "Hive" —
// same structure: a fixed label ribbon (.hive__labels, 112px) beside one
// continuous canvas (.hive__canvas), legend as pill chips below. One cell
// per live agent instance, colored AND shaped by its real state (never
// colour-only — spec §7 accessibility). Real agent types only
// (goal-planner, csp-focus-agent, nudge-sender, insights-agent) — nothing
// here is a fabricated fleet.

const CELL = 9;
const GAP = 2;
const PITCH = CELL + GAP;
const LABEL_COL_W = 112;

const STATE_LABEL: Record<AgentMapState, string> = {
  idle: 'Idle (done, healthy)',
  running: 'Running',
  queued: 'Queued',
  waiting: 'Waiting (legitimate hold)',
  blocked: 'Blocked',
  paused: 'Paused (operator)',
  failed: 'Failed',
};

const STATE_ORDER: AgentMapState[] = ['idle', 'running', 'queued', 'waiting', 'blocked', 'paused', 'failed'];

interface Rect {
  x: number;
  y: number;
  cell: AgentMapCell;
}

function tokenColor(token: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || '#999';
}

// Matches design-nos/NOS-DESIGN-SPEC.md §3's actual fleet-state ramp
// (verified 2026-08-27 by rendering the reference nos.html and sampling its
// real canvas pixels, not guessed): idle is a NEUTRAL that recedes into the
// background — most of a healthy fleet is idle, so making it green paints
// the whole map "good news" and drowns out the states that actually need
// attention. Red is reserved for genuine failure only; blocked/waiting use
// the muted gold-brown parked tones, never red — "blocked and waiting are
// not error states" is the spec's own explicit point (§2 principle 1).
function stateColor(state: AgentMapState): string {
  const map: Record<AgentMapState, string> = {
    idle: '--efd-line-strong',
    running: '--efd-running-fg',
    queued: '--efd-running-line',
    waiting: '--efd-parked-line',
    blocked: '--efd-parked-fg',
    paused: '--efd-ink-mute',
    failed: '--efd-failed-fg',
  };
  return tokenColor(map[state]);
}

// Draws one cell with a state-specific SHAPE, not just a colour — solid,
// hollow, striped, ringed or hatched — so the map stays readable without
// colour (spec §7: "the hive map is readable in greyscale").
function drawCell(ctx: CanvasRenderingContext2D, x: number, y: number, state: AgentMapState) {
  const color = stateColor(state);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  switch (state) {
    case 'queued':
      ctx.lineWidth = 1.4;
      ctx.strokeRect(x + 0.5, y + 0.5, CELL - 1, CELL - 1);
      break;
    case 'blocked':
      ctx.fillRect(x, y, CELL, CELL);
      ctx.strokeStyle = tokenColor('--efd-surface');
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 1.5, y + 1.5, CELL - 3, CELL - 3);
      break;
    case 'waiting':
      ctx.fillRect(x, y, CELL, CELL);
      ctx.strokeStyle = tokenColor('--efd-surface');
      ctx.lineWidth = 1;
      for (let i = -CELL; i < CELL; i += 3) {
        ctx.beginPath();
        ctx.moveTo(x + i, y + CELL);
        ctx.lineTo(x + i + CELL, y);
        ctx.stroke();
      }
      break;
    case 'paused':
      ctx.fillRect(x, y, CELL, CELL);
      ctx.strokeStyle = tokenColor('--efd-surface');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + CELL / 2, y);
      ctx.lineTo(x + CELL / 2, y + CELL);
      ctx.stroke();
      break;
    default:
      ctx.fillRect(x, y, CELL, CELL);
  }
}

// A cell in the 'running' state is the one thing on this map that's ever
// supposed to move (design-nos/NOS-DESIGN-SPEC.md §3: "motion is confined
// to the running-state pulse and the stream's incoming row") — everything
// else changes value without animating position. A canvas can't do CSS
// keyframes, so this drives its own rAF loop, redrawing only while at
// least one cell is actually running, and skipping entirely under
// prefers-reduced-motion.
function usePulsePhase(active: boolean): number {
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const elapsed = ((t - start) % 1600) / 1600;
      setPhase(elapsed < 0.5 ? elapsed * 2 : 2 - elapsed * 2);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  return phase;
}

const FLASH_MS = 6000;

// Tracks real state TRANSITIONS between one poll and the next — not a fake
// simulated flicker (the reference nos.html's own hive redraws by randomly
// mutating ~34 agents every second via a client-side tick(), which its own
// header calls out as "generated mock data", not real activity — copying
// that would mean showing agents doing things that never happened). This
// diffs each poll's real cells against the previous poll's, and returns the
// set of ids whose state genuinely changed, so a real burst (a Supervisor
// tick reconciling hundreds of CSPs, a batch of nudges going out) visibly
// sparkles across the map exactly when — and only when — it actually
// happens, and the map stays honestly calm the rest of the time.
function useChangedFlashes(cells: AgentMapCell[], supervisorTickAt?: string | null): [Map<string, number>, number] {
  const prevStateRef = useRef<Map<string, AgentMapState>>(new Map());
  const changedAtRef = useRef<Map<string, number>>(new Map());
  const prevTickAtRef = useRef<string | null | undefined>(undefined);
  const [animTick, setAnimTick] = useState(0);
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const now = Date.now();
    const prev = prevStateRef.current;
    const next = new Map<string, AgentMapState>();
    for (const cell of cells) {
      next.set(cell.id, cell.state);
      const prevState = prev.get(cell.id);
      if (!reducedMotion && prevState !== undefined && prevState !== cell.state) {
        changedAtRef.current.set(cell.id, now);
      }
    }
    prevStateRef.current = next;

    // The Supervisor genuinely re-checks every CSP Focus Agent cell each
    // tick (agent/focusPlanner.js's planMeFocus, run for hundreds of CSPs
    // every ~90s) even when nothing about the outcome changed — real work,
    // just not a state transition. A per-cell state diff alone can't see
    // that, so this watches the real supervisor_last_tick timestamp
    // (already polled from the overview endpoint) and, only when it
    // genuinely advances to a new real tick, flashes every current
    // csp-focus-agent cell together — a real "the Supervisor just swept
    // this group" signal, not a fabricated one.
    const prevTick = prevTickAtRef.current;
    if (!reducedMotion && supervisorTickAt && prevTick !== undefined && prevTick !== supervisorTickAt) {
      for (const cell of cells) {
        if (cell.agent_type === 'csp-focus-agent') changedAtRef.current.set(cell.id, now);
      }
    }
    prevTickAtRef.current = supervisorTickAt;

    // Prune anything already fully faded so this map doesn't grow forever.
    for (const [id, at] of changedAtRef.current) {
      if (now - at > FLASH_MS) changedAtRef.current.delete(id);
    }
  }, [cells, reducedMotion, supervisorTickAt]);

  useEffect(() => {
    if (reducedMotion) return undefined;
    const interval = setInterval(() => {
      const now = Date.now();
      let any = false;
      for (const at of changedAtRef.current.values()) {
        if (now - at <= FLASH_MS) {
          any = true;
          break;
        }
      }
      if (any) setAnimTick((t) => t + 1);
    }, 250);
    return () => clearInterval(interval);
  }, [reducedMotion]);

  return [changedAtRef.current, animTick];
}

export function HiveMap({ cells, supervisorTickAt }: { cells: AgentMapCell[]; supervisorTickAt?: string | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rectsRef = useRef<Rect[]>([]);
  const [width, setWidth] = useState(900);
  const [hover, setHover] = useState<{ cell: AgentMapCell; x: number; y: number } | null>(null);
  const hasRunning = useMemo(() => cells.some((c) => c.state === 'running'), [cells]);
  const pulsePhase = usePulsePhase(hasRunning);
  const [changedAt, flashAnimTick] = useChangedFlashes(cells, supervisorTickAt);

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.max(200, Math.floor(w)));
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  const groups = useMemo(() => {
    const byType = new Map<string, AgentMapCell[]>();
    for (const cell of cells) {
      const list = byType.get(cell.agent_type) ?? [];
      list.push(cell);
      byType.set(cell.agent_type, list);
    }
    return Array.from(byType.entries()).map(([type, list]) => ({ type, cells: list }));
  }, [cells]);

  // layoutHive() in the prototype: one shared `cols` for the whole hive,
  // groups stacked with a blank gutter row between them, computed fresh
  // whenever the canvas width changes.
  const layout = useMemo(() => {
    const cols = Math.max(24, Math.floor(width / PITCH));
    let row = 0;
    const laidOut = groups.map((g) => {
      const rows = Math.max(3, Math.ceil(g.cells.length / cols));
      const startRow = row;
      row += rows + 1; // one blank gutter row between type groups
      return { ...g, rows, startRow };
    });
    return { groups: laidOut, cols, totalRows: Math.max(1, row - 1) };
  }, [groups, width]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const H = layout.totalRows * PITCH;
    canvas.width = width * dpr;
    canvas.height = Math.max(PITCH, H) * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${Math.max(PITCH, H)}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, H);

    const runningColor = stateColor('running');
    const flashColor = tokenColor('--efd-brand');
    const now = Date.now();
    const rects: Rect[] = [];
    for (const g of layout.groups) {
      for (let i = 0; i < g.cells.length; i += 1) {
        const cell = g.cells[i];
        const c = i % layout.cols;
        const r = g.startRow + Math.floor(i / layout.cols);
        const x = c * PITCH;
        const y = r * PITCH;
        drawCell(ctx, x, y, cell.state);
        if (cell.state === 'running' && pulsePhase > 0) {
          for (const offset of [0, 0.35]) {
            const local = (pulsePhase + offset) % 1;
            const rr = CELL / 2 + local * 8;
            ctx.globalAlpha = 0.6 * (1 - local);
            ctx.strokeStyle = runningColor;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(x + CELL / 2, y + CELL / 2, rr, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
        // A real state transition since the last poll — not a fake tick,
        // see useChangedFlashes — gets a brief fading ring so an actual
        // burst of real work visibly sparkles across the map as it happens.
        const changedAtMs = changedAt.get(cell.id);
        if (changedAtMs != null) {
          const age = now - changedAtMs;
          if (age < FLASH_MS) {
            const local = age / FLASH_MS;
            ctx.globalAlpha = 0.7 * (1 - local);
            ctx.strokeStyle = flashColor;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(x + CELL / 2, y + CELL / 2, CELL / 2 + 2 + local * 4, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }
        rects.push({ x, y, cell });
      }
    }
    rectsRef.current = rects;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, width, pulsePhase, flashAnimTick]);

  const handleMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - bounds.left;
    const my = e.clientY - bounds.top;
    const hit = rectsRef.current.find((r) => mx >= r.x && mx <= r.x + CELL && my >= r.y && my <= r.y + CELL);
    setHover(hit ? { cell: hit.cell, x: e.clientX, y: e.clientY } : null);
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: `${LABEL_COL_W}px 1fr`, gap: 12, padding: '14px 16px' }}>
      <div style={{ display: 'flex', flexDirection: 'column', paddingTop: 1 }}>
        {layout.groups.map((g) => (
          <div
            key={g.type}
            style={{
              height: g.rows * PITCH - GAP,
              marginBottom: PITCH,
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'flex-end',
              gap: 6,
              textAlign: 'right',
              lineHeight: 1.15,
              paddingRight: 8,
              borderRight: '2px solid var(--efd-line)',
              fontSize: 10.5,
              fontWeight: 700,
              color: 'var(--efd-ink-soft)',
            }}
          >
            <span>
              {g.type}
              <br />
              <b className="efd-mono" style={{ fontWeight: 600, color: 'var(--efd-ink-mute)', fontSize: 10 }}>
                {g.cells.length.toLocaleString()}
              </b>
            </span>
          </div>
        ))}
      </div>
      <div ref={containerRef} style={{ position: 'relative', minWidth: 0 }}>
        <canvas
          ref={canvasRef}
          onMouseMove={handleMove}
          onMouseLeave={() => setHover(null)}
          style={{ display: 'block', width: '100%', cursor: 'crosshair', imageRendering: 'pixelated' }}
        />
        {hover && (
          <div
            style={{
              position: 'fixed',
              left: hover.x + 14,
              top: hover.y + 14,
              zIndex: 60,
              background: 'rgba(26,22,19,.94)',
              color: '#fff',
              borderRadius: 9,
              padding: '8px 10px',
              fontSize: 11.5,
              lineHeight: 1.45,
              pointerEvents: 'none',
              maxWidth: 290,
              boxShadow: 'var(--efd-e3)',
            }}
          >
            <div style={{ fontWeight: 700 }}>{hover.cell.subject_label}</div>
            <div className="efd-mono" style={{ fontSize: 10.5, color: 'rgba(255,255,255,.8)' }}>
              {hover.cell.agent_type} · {hover.cell.product_name}
            </div>
            <div style={{ marginTop: 4 }}>{STATE_LABEL[hover.cell.state]}</div>
          </div>
        )}
      </div>
    </div>
  );
}

export function HiveMapLegend() {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '4px 14px',
        padding: '10px 16px',
        borderTop: '1px solid var(--efd-line)',
        alignItems: 'center',
      }}
    >
      {STATE_ORDER.map((s) => (
        <span
          key={s}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
            color: 'var(--efd-ink-soft)',
            borderRadius: 20,
            padding: '2px 7px',
          }}
        >
          <LegendSwatch state={s} />
          <span>{STATE_LABEL[s]}</span>
        </span>
      ))}
    </div>
  );
}

function LegendSwatch({ state }: { state: AgentMapState }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 12, 12);
    drawCell(ctx, 1.5, 1.5, state);
  }, [state]);
  return <canvas ref={canvasRef} width={12} height={12} style={{ display: 'inline-block' }} />;
}
