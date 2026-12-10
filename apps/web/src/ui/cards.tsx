import React, { useCallback, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import './cards.css';

/** The card look shared by Today and Dashboard: light by default, dark on request, remembered per browser. */
export type CardTheme = 'dark' | 'light';

export function useCardTheme(): [CardTheme, () => void] {
  const [theme, setTheme] = useState<CardTheme>(() => {
    try { return localStorage.getItem('tara.cards.theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  });
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next: CardTheme = t === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('tara.cards.theme', next); } catch { /* not remembering is fine */ }
      return next;
    });
  }, []);
  return [theme, toggle];
}

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'mute';

export function Badge({ tone = 'mute', children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className={`cd-badge ${tone}`}>{children}</span>;
}

export interface KpiCardProps {
  icon: string;
  label: string;
  value: React.ReactNode;
  badge?: string;
  badgeTone?: Tone;
  sub?: React.ReactNode;
  subTone?: Tone;
  to?: string;
  testid?: string;
  aria?: string;
  /** a few recent values, drawn as a small trend line in the corner */
  spark?: number[];
  tone?: Tone;
}

/** A small number card. With `to` it is a link to the full page behind the number. */
export function KpiCard({ icon, label, value, badge, badgeTone, sub, subTone, to, testid, aria, spark, tone }: KpiCardProps) {
  const body = (
    <>
      <div className="cd-kpi-top">
        <span className={`cd-ico ${tone ?? badgeTone ?? 'info'}`} aria-hidden="true">{icon}</span>
        {badge && <Badge tone={badgeTone}>{badge}</Badge>}
      </div>
      <div className="cd-kpi-label">{label}</div>
      <div className="cd-kpi-value">{value}{spark && spark.length > 1 && <Spark values={spark} tone={tone ?? badgeTone ?? 'info'} />}</div>
      {sub && <div className={`cd-kpi-sub ${subTone ?? 'mute'}`}>{sub}</div>}
    </>
  );
  const inRouter = useInRouterContext();
  if (to && !inRouter) return <a href={to} className="cd-card cd-kpi cd-link" data-testid={testid} aria-label={aria}>{body}</a>;
  return to ? (
    <Link to={to} className="cd-card cd-kpi cd-link" data-testid={testid} aria-label={aria}>{body}</Link>
  ) : (
    <div className="cd-card cd-kpi" data-testid={testid}>{body}</div>
  );
}

/** A tiny trend line, no axes. */
export function Spark({ values, tone = 'info' }: { values: number[]; tone?: Tone }) {
  const W = 84, H = 30, max = Math.max(1, ...values), min = Math.min(...values);
  const span = Math.max(1, max - min);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * W},${H - 3 - ((v - min) / span) * (H - 6)}`);
  return (
    <svg className={`cd-spark ${tone}`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      <polyline points={`0,${H} ${pts.join(' ')} ${W},${H}`} className="cd-spark-fill" stroke="none" />
      <polyline points={pts.join(' ')} fill="none" className="cd-spark-line" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Card({ title, right, children, className = '', testid }: { title?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string; testid?: string }) {
  return (
    <section className={`cd-card ${className}`} data-testid={testid}>
      {(title || right) && (
        <header className="cd-card-head">
          <h2>{title}</h2>
          {right && <div className="cd-card-right">{right}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export interface ChartSeries { key: string; label: string; color: string; values: number[] }

/** A smooth line chart with a hover marker. Labels run along the bottom; nothing here needs a library. */
export function LineChart({ labels, series, ariaLabel, format = (n: number) => n.toLocaleString('en-IN') }: { labels: string[]; series: ChartSeries[]; ariaLabel: string; format?: (n: number) => string }) {
  const W = 640, H = 190, L = 40, R = 30, T = 12, B = 28;
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / nice) * nice;
  const x = (i: number) => L + (n <= 1 ? 0 : (i / (n - 1)) * (W - L - R));
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const path = (vals: number[]) => {
    if (vals.length === 0) return '';
    let d = `M${x(0)},${y(vals[0])}`;
    for (let i = 1; i < vals.length; i += 1) {
      const cx = (x(i - 1) + x(i)) / 2;
      d += ` C${cx},${y(vals[i - 1])} ${cx},${y(vals[i])} ${x(i)},${y(vals[i])}`;
    }
    return d;
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
  const step = Math.max(1, Math.ceil(n / 8));
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))));
  };
  return (
    <div className="cd-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel} onPointerMove={move} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="cd-grid" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" className="cd-axis">{t >= 1000 ? `${Math.round(t / 100) / 10}k` : Math.round(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % step === 0 ? <text key={l} x={x(i)} y={H - 8} textAnchor="middle" className="cd-axis">{l}</text> : null))}
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`cd-area-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {series.map((s) => s.values.length > 1 && <path key={`a${s.key}`} d={`${path(s.values)} L${x(s.values.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#cd-area-${s.key})`} />)}
        {series.map((s) => <path key={s.key} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2.6" strokeLinecap="round" />)}
        {series.map((s) => s.values.length > 0 && <circle key={`e${s.key}`} cx={x(s.values.length - 1)} cy={y(s.values[s.values.length - 1])} r="4" fill={s.color} stroke="var(--cd-card)" strokeWidth="2" />)}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="cd-hover-line" />
            {series.map((s) => <circle key={s.key} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r="5" fill={s.color} stroke="var(--cd-card)" strokeWidth="2" />)}
          </g>
        )}
      </svg>
      {hover !== null && (
        <div className="cd-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
          <b>{labels[hover]}</b>
          {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}: {format(s.values[hover] ?? 0)}</span>)}
        </div>
      )}
      <div className="cd-legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>
    </div>
  );
}

/** The coloured scale (At risk → Strong) with a "You" marker at `pct` (0–100). */
export function ScaleBar({ pct, left, mid, right }: { pct: number; left: string; mid: string; right: string }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="cd-scale">
      <div className="cd-scale-track" role="img" aria-label={`You are at ${Math.round(p)} out of 100`}>
        <span className="cd-scale-you" style={{ left: `${p}%` }}><em>You</em><i /></span>
      </div>
      <div className="cd-scale-labels"><span>{left}</span><span>{mid}</span><span>{right}</span></div>
    </div>
  );
}

export function MeterRow({ label, value, max, tone = 'info', shown }: { label: string; value: number; max: number; tone?: Tone; shown?: string }) {
  const w = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="cd-meter">
      <span>{label}</span>
      <div className="cd-meter-bar"><div className={tone} style={{ width: `${w}%` }} /></div>
      <b>{shown ?? value.toLocaleString('en-IN')}</b>
    </div>
  );
}

/**
 * The small print, one click away: a pill with an (i); clicking it opens a neat card with the explanation, and clicking again,
 * the x, Esc or anywhere outside closes it. Keeps the page calm while the full "how is this worked out" stays available.
 */
export function InfoPop({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  return (
    <span className="cd-info" ref={root}>
      <button type="button" className={open ? 'cd-info-btn on' : 'cd-info-btn'} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="cd-info-i" aria-hidden="true">i</span>{label}
      </button>
      {open && (
        <div className="cd-info-card" role="dialog" aria-label={title ?? label}>
          <div className="cd-info-head"><b>{title ?? label}</b><button type="button" className="cd-info-x" onClick={() => setOpen(false)} aria-label="Close">×</button></div>
          <div className="cd-info-body">{children}</div>
        </div>
      )}
    </span>
  );
}

export function ThemeButton({ theme, onToggle }: { theme: CardTheme; onToggle: () => void }) {
  return (
    <button type="button" className="cd-round" onClick={onToggle} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
      {theme === 'dark' ? '☀' : '☾'}
    </button>
  );
}
