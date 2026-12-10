import React, { useId, useState } from 'react';
import './metric-chart.css';

export interface ChartSeries { key: string; label: string; color: string; dashed?: boolean; points: Array<{ x: number; y: number }> }

const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${(v / 1e5).toFixed(1)} L`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  return String(Math.round(v * 10) / 10);
}
/** A round maximum for the top of the axis, so the gridlines fall on readable numbers. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/**
 * A line chart that can be read without squinting: gridlines on round numbers, a day axis, a legend, a crosshair that names every line's value on that day, and a
 * horizontal target line when there is one. Several lines share the axis (this month, last month).
 */
export function MetricChart({ title, series, target, targetLabel, xLabel = 'Day of the month', format = n0, height = 260 }: {
  title: string; series: ChartSeries[]; target?: number | null; targetLabel?: string; xLabel?: string; format?: (v: number) => string; height?: number;
}) {
  const uid = useId();
  const [hover, setHover] = useState<number | null>(null);
  const W = 760; const H = height; const L = 54; const R = 14; const T = 14; const B = 30;
  const xs = series.flatMap((s) => s.points.map((p) => p.x));
  if (xs.length === 0) return <div className="mchart-empty">Nothing to chart yet.</div>;
  const x0 = Math.min(...xs); const x1 = Math.max(...xs, x0 + 1);
  const ymax = niceMax(Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.y)), target ?? 0));
  const px = (x: number) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const py = (y: number) => T + (1 - y / ymax) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * ymax);
  const xTicks: number[] = [];
  for (let x = x0; x <= x1; x += x1 - x0 > 20 ? 5 : x1 - x0 > 10 ? 2 : 1) xTicks.push(x);
  const at = (s: ChartSeries, x: number) => s.points.find((p) => p.x === x);
  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * W;
    const x = Math.round(x0 + ((sx - L) / (W - L - R)) * (x1 - x0));
    setHover(x < x0 || x > x1 ? null : x);
  };
  return (
    <figure className="mchart" data-testid="metric-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${series.map((s) => s.label).join(' against ')}`} onMouseMove={move} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={py(t)} y2={py(t)} className="grid" />
            <text x={L - 8} y={py(t) + 4} textAnchor="end" className="ax">{compact(t)}</text>
          </g>
        ))}
        {xTicks.map((x) => <text key={x} x={px(x)} y={H - 10} textAnchor="middle" className="ax">{x}</text>)}
        <text x={(L + W - R) / 2} y={H - 0} textAnchor="middle" className="axl">{xLabel}</text>
        {target ? (
          <g>
            <line x1={L} x2={W - R} y1={py(target)} y2={py(target)} className="target" />
            <text x={W - R - 4} y={py(target) - 5} textAnchor="end" className="targetl">{targetLabel ?? 'Target'} {compact(target)}</text>
          </g>
        ) : null}
        {series.map((s) => (
          <g key={s.key}>
            <polyline points={s.points.map((p) => `${px(p.x)},${py(p.y)}`).join(' ')} fill="none" stroke={s.color} strokeWidth={s.dashed ? 2 : 3} strokeDasharray={s.dashed ? '6 5' : undefined} strokeLinejoin="round" strokeLinecap="round" />
            {s.points.length > 0 && <circle cx={px(s.points[s.points.length - 1].x)} cy={py(s.points[s.points.length - 1].y)} r="4" fill={s.color} />}
          </g>
        ))}
        {hover !== null && (
          <g>
            <line x1={px(hover)} x2={px(hover)} y1={T} y2={H - B} className="cross" />
            {series.map((s) => { const p = at(s, hover); return p ? <circle key={s.key} cx={px(hover)} cy={py(p.y)} r="4.5" fill="#fff" stroke={s.color} strokeWidth="2.5" /> : null; })}
          </g>
        )}
        <desc id={uid}>{series.map((s) => `${s.label}: ${s.points.length} points`).join('; ')}</desc>
      </svg>
      {hover !== null && (
        <div className="mchart-tip" role="status" data-testid="chart-tip" style={{ left: `${(px(hover) / W) * 100}%` }}>
          <b>{xLabel === 'Day of the month' ? `Day ${hover}` : `${xLabel} ${hover}`}</b>
          {series.map((s) => { const p = at(s, hover); return p ? <span key={s.key}><i style={{ background: s.color }} />{s.label} <b>{format(p.y)}</b></span> : null; })}
        </div>
      )}
      <figcaption className="mchart-key">
        {series.map((s) => <span key={s.key}><i style={{ background: s.color, opacity: s.dashed ? 0.55 : 1 }} />{s.label}</span>)}
        {target ? <span><i className="t" />{targetLabel ?? 'Target'}</span> : null}
      </figcaption>
    </figure>
  );
}

export default MetricChart;
