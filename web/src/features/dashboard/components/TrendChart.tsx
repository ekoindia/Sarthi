import React, { useMemo, useState } from 'react';

export interface TrendSeries {
  key: string;
  label: string;
  color: string;
  points: Array<{ period: string; value: number }>;
}

const WIDTH = 560;
const HEIGHT = 200;
const PAD_L = 40;
const PAD_R = 12;
const PAD_T = 14;
const PAD_B = 26;

/**
 * Dependency-free multi-line SVG trend chart (no chart library is installed
 * in this repo — the app-shell's package.json is owned by a different track).
 * Renders a minimum-6-months time series per functional-spec §7.5 AC3; the
 * caller is responsible for requesting that range from the API.
 */
export function TrendChart({
  series,
  unitLabel,
  formatValue = (v) => String(Math.round(v)),
  emptyMessage = 'No trend data yet for this slice.',
}: {
  series: TrendSeries[];
  unitLabel?: string;
  formatValue?: (value: number) => string;
  emptyMessage?: string;
}) {
  const [hover, setHover] = useState<{ x: number; period: string; values: Array<{ label: string; color: string; value: number }> } | null>(
    null,
  );

  const periods = useMemo(() => {
    const set = new Set<string>();
    series.forEach((s) => s.points.forEach((p) => set.add(p.period)));
    return Array.from(set).sort();
  }, [series]);

  const hasData = periods.length > 0 && series.some((s) => s.points.length > 0);

  const { minV, maxV } = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    series.forEach((s) => s.points.forEach((p) => { min = Math.min(min, p.value); max = Math.max(max, p.value); }));
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { minV: 0, maxV: 1 };
    if (min === max) { min -= 1; max += 1; }
    const padding = (max - min) * 0.12;
    return { minV: Math.min(0, min - padding), maxV: max + padding };
  }, [series]);

  const xFor = (period: string) => {
    const idx = periods.indexOf(period);
    if (periods.length <= 1) return PAD_L + (WIDTH - PAD_L - PAD_R) / 2;
    return PAD_L + (idx / (periods.length - 1)) * (WIDTH - PAD_L - PAD_R);
  };
  const yFor = (value: number) => {
    const t = (value - minV) / (maxV - minV || 1);
    return HEIGHT - PAD_B - t * (HEIGHT - PAD_T - PAD_B);
  };

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => minV + t * (maxV - minV));

  if (!hasData) {
    return <div className="efd-empty">{emptyMessage}</div>;
  }

  return (
    <div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width="100%"
        height={HEIGHT}
        role="img"
        aria-label={`Trend chart${unitLabel ? ` (${unitLabel})` : ''}`}
        onMouseLeave={() => setHover(null)}
      >
        {gridLines.map((v, i) => (
          <g key={i}>
            <line x1={PAD_L} x2={WIDTH - PAD_R} y1={yFor(v)} y2={yFor(v)} stroke="var(--efd-line)" strokeWidth={1} />
            <text x={4} y={yFor(v) + 4} fontSize={10} fill="var(--efd-ink-mute)">
              {formatValue(v)}
            </text>
          </g>
        ))}

        {periods.map((p, i) => (
          <text
            key={p}
            x={xFor(p)}
            y={HEIGHT - 8}
            fontSize={10}
            fill="var(--efd-ink-mute)"
            textAnchor={i === 0 ? 'start' : i === periods.length - 1 ? 'end' : 'middle'}
          >
            {p}
          </text>
        ))}

        {series.map((s) => {
          const pts = periods
            .map((p) => s.points.find((pt) => pt.period === p))
            .filter((pt): pt is { period: string; value: number } => !!pt);
          if (pts.length === 0) return null;
          const path = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xFor(pt.period)} ${yFor(pt.value)}`).join(' ');
          return (
            <g key={s.key}>
              <path d={path} fill="none" stroke={s.color} strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" />
              {pts.map((pt) => (
                <circle key={pt.period} cx={xFor(pt.period)} cy={yFor(pt.value)} r={3} fill={s.color} />
              ))}
            </g>
          );
        })}

        {periods.map((p) => (
          <rect
            key={`hit-${p}`}
            x={xFor(p) - (WIDTH / Math.max(1, periods.length)) / 2}
            y={PAD_T}
            width={WIDTH / Math.max(1, periods.length)}
            height={HEIGHT - PAD_T - PAD_B}
            fill="transparent"
            onMouseEnter={() =>
              setHover({
                x: xFor(p),
                period: p,
                values: series
                  .map((s) => ({ label: s.label, color: s.color, value: s.points.find((pt) => pt.period === p)?.value ?? NaN }))
                  .filter((v) => !Number.isNaN(v.value)),
              })
            }
          >
            <title>
              {p}: {series.map((s) => `${s.label} ${formatValue(s.points.find((pt) => pt.period === p)?.value ?? NaN)}`).join(', ')}
            </title>
          </rect>
        ))}

        {hover && <line x1={hover.x} x2={hover.x} y1={PAD_T} y2={HEIGHT - PAD_B} stroke="var(--efd-ink-mute)" strokeDasharray="3 3" />}
      </svg>
      <div className="efd-chart-legend">
        {series.map((s) => (
          <span key={s.key} className="efd-lg efd-line">
            <i className="efd-sw" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      {hover && (
        <div style={{ fontSize: 12, color: 'var(--efd-ink-soft)', marginTop: 4 }}>
          <b>{hover.period}</b> ·{' '}
          {hover.values.map((v, i) => (
            <span key={v.label}>
              {i > 0 && ', '}
              {v.label}: {formatValue(v.value)}
              {unitLabel === 'percent' ? '%' : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
