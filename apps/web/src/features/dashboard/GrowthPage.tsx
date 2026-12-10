import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Badge, Card, InfoPop, KpiCard, MeterRow } from '../../ui/cards';
import '../../ui/cards.css';
import './growth.css';
import { fullMonth } from '../../ui/format';

interface GrowthNode {
  level: 'business' | 'circle' | 'district' | 'csp' | 'rm';
  node_key: string;
  node_name: string;
  parent_key: string | null;
  rm_name: string | null;
  revenue: number;
  baseline: number;
  comparator: number;
  growth_pct: number | null;
  delta: number;
  status: 'grow' | 'stable' | 'degrow';
  provisional: number;
  rank_in_parent: number | null;
  sibling_count: number | null;
  child_count: number;
}

interface GrowthResponse {
  metric: 'commission' | 'activity';
  month: string | null;
  months: string[];
  last_run: { status: string; finished_at: number | null; error: string | null } | null;
  summary: GrowthNode | null;
  nodes: GrowthNode[];
}

interface Escalation {
  id: string;
  level: string;
  node_key: string;
  node_name: string;
  rm_name: string | null;
  opened_at: number;
  ledger: {
    months: Array<{ month: string; revenue: number; baseline: number; status: string }>;
    products: Array<Record<string, number | string>>;
  };
}

const STATUS: Record<string, { label: string; tone: 'good' | 'mute' | 'bad' }> = {
  grow: { label: 'Growing', tone: 'good' },
  stable: { label: 'Stable', tone: 'mute' },
  degrow: { label: 'Slipping', tone: 'bad' },
};

const AVATARS = ['#0a84c6', '#12905a', '#d9730d', '#7a5af0', '#0f766e', '#c2410c', '#be185d', '#4f6b8a'];
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const avatarColor = (name: string) => AVATARS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATARS.length];

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const num = (n: number) => Math.round(n).toLocaleString('en-IN');
const pct = (n: number | null) => (n === null ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`);

type View = { level: GrowthNode['level']; parent?: string; rm?: string; label: string };
const NEXT_LEVEL: Record<string, GrowthNode['level'] | null> = { circle: 'district', district: 'csp', rm: 'csp', csp: null, business: 'circle' };

/**
 * Month-on-month growth, deterministic (apps/server/src/jobs/growthScoring): every
 * circle, district, RM and CSP is judged on revenue (commission) against its
 * own baseline — the median of its last three closed months — and ranked
 * against its siblings. Drill from the whole business down to one CSP, or go
 * by RM. A node that declined two closed months running is listed under
 * "Needs attention" with the numbers that show it.
 */
export function GrowthPage() {
  const { businessId, picker } = useBusinessScope();
  const [metric, setMetric] = useState<'commission' | 'activity'>('commission');
  const [month, setMonth] = useState<string | undefined>();
  const [trail, setTrail] = useState<View[]>([{ level: 'circle', label: 'All circles' }]);
  const [data, setData] = useState<GrowthResponse | null>(null);
  const [esc, setEsc] = useState<Escalation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const view = trail[trail.length - 1];

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<GrowthResponse>('/agent/growth', { query: { businessId, metric, month, level: view.level, parent: view.parent, rm: view.rm } })
      .then((d) => (setData(d), setError(null)))
      .catch((e) => setError(e.message));
    apiRequest<{ escalations: Escalation[] }>('/agent/growth/escalations', { query: { businessId, metric } })
      .then((d) => setEsc(d.escalations))
      .catch(() => setEsc([]));
  }, [businessId, metric, month, view.level, view.parent, view.rm]);

  useEffect(load, [load]);

  const drill = (n: GrowthNode) => {
    const next = NEXT_LEVEL[n.level];
    if (!next) return;
    setTrail([...trail, n.level === 'rm' ? { level: 'csp', rm: n.node_key, label: n.node_name } : { level: next, parent: n.node_key, label: n.node_name }]);
  };

  const runNow = () => {
    if (!businessId) return;
    setRunning(true);
    apiRequest('/agent/growth/run', { method: 'POST', query: { businessId } })
      .then(load)
      .catch((e) => setError(e.message))
      .finally(() => setRunning(false));
  };

  if (!businessId) return <div className="cd cd-light"><div className="cd-empty">{picker}Pick a business to see growth.</div></div>;
  if (error) return <div className="cd cd-light"><div role="alert" className="cd-error">{picker}Could not load growth: {error}</div></div>;
  if (!data) return <div className="cd cd-light"><div className="cd-skel" aria-busy="true"><i /><i /></div></div>;

  const s = data.summary;
  const provisional = Boolean(s && s.provisional);
  const fmt = metric === 'commission' ? inr : num;
  const growing = data.nodes.filter((n) => n.status === 'grow').length;
  const slipping = data.nodes.filter((n) => n.status === 'degrow').length;
  const stable = data.nodes.filter((n) => n.status === 'stable').length;
  const levelWord = view.level === 'csp' ? 'partners' : view.level === 'rm' ? 'RMs' : view.level === 'district' ? 'districts' : 'circles';
  const maxAbs = Math.max(1, ...data.nodes.map((n) => Math.abs(n.growth_pct ?? 0)));

  return (
    <div className="cd cd-light" data-testid="growth-page">
      <header className="cd-bar">
        <div>
          <h1>Growing or slipping partners</h1>
          <div className="cd-bar-sub">
            {data.last_run ? `Last checked ${data.last_run.finished_at ? new Date(data.last_run.finished_at).toLocaleString('en-IN') : 'just now'} (${data.last_run.status})` : 'Not checked yet'} · each one is compared with its own usual month
          </div>
        </div>
        <div className="cd-bar-space" />
        {picker}
        <select className="cd-select" value={data.month ?? ''} onChange={(e) => setMonth(e.target.value || undefined)} aria-label="Month">
          {data.months.map((m) => (
            <option key={m} value={m}>{fullMonth(m)}</option>
          ))}
        </select>
        <button type="button" className="cd-link-btn" onClick={runNow} disabled={running}>{running ? 'Scoring…' : 'Re-score now'}</button>
      </header>

      <div className="gr-row">
        <div className="gr-seg" role="group" aria-label="What to measure">
          {(['commission', 'activity'] as const).map((m) => (
            <button key={m} type="button" onClick={() => (setMetric(m), setMonth(undefined))} disabled={metric === m} data-testid={`growth-metric-${m}`}>
              {m === 'commission' ? 'Commission earned' : 'Transactions (live)'}
            </button>
          ))}
        </div>
        <InfoPop label="How is this worked out?">
          <div className="gr-info">
            <p>{metric === 'commission'
              ? 'Commission earned is final and posted by SBI after the month ends, so the newest month here is not the current month.'
              : 'Transactions done, live from the daily reports. This is how the current month is judged while commission is still posting.'}</p>
            <p>Each one is compared with the middle value of its last three closed months.
              {provisional ? ' This month is still open, so it is compared with that usual figure scaled to the days of data so far.' : ''}</p>
          </div>
        </InfoPop>
      </div>

      {s && (
        <div className="cd-grid4" data-testid="growth-summary">
          <KpiCard icon="📈" label={`Whole business, ${fullMonth(data.month)}`} value={pct(s.growth_pct)} badge={STATUS[s.status].label} badgeTone={STATUS[s.status].tone} sub={`${fmt(s.revenue)} against ${fmt(s.comparator)} expected`} />
          <KpiCard icon="🌱" label={`Growing ${levelWord}`} value={growing} badge="Growing" badgeTone="good" sub="doing better than usual" />
          <KpiCard icon="⚠️" label={`Slipping ${levelWord}`} value={slipping} badge="Slipping" badgeTone="bad" sub="doing worse than usual" />
          <KpiCard icon="🤝" label="Partners counted" value={num(s.child_count)} badge={`${stable} stable here`} badgeTone="mute" sub="CSPs in this month's score" />
        </div>
      )}

      {esc.length > 0 && (
        <div className="gr-card-gap" data-testid="growth-escalations">
          <Card title={`Needs attention (${esc.length})`} right={<Badge tone="bad">Slipped two months running</Badge>}>
            <div className="cd-text">These went down two closed months in a row.</div>
            {esc.slice(0, 15).map((e) => (
              <div key={e.id} className="gr-alert">
                <div className="gr-person">
                  <span className="gr-av" style={{ background: avatarColor(e.node_name) }} aria-hidden="true">{initials(e.node_name)}</span>
                  <div><b>{e.node_name}</b><small>{e.level}{e.rm_name ? ` · RM ${e.rm_name}` : ''}</small></div>
                </div>
                <div className="gr-path">
                  {e.ledger.months.map((m) => `${fullMonth(m.month)}: ${fmt(m.revenue)} vs ${fmt(m.baseline)}`).join('  →  ')}
                </div>
                {e.ledger.products.length > 0 && (
                  <div className="gr-swing">
                    Biggest product swings: {e.ledger.products.slice(0, 3).map((p) => `${p.product} (${e.ledger.months.map((m) => inr(Number(p[m.month]) || 0)).join(' → ')})`).join(', ')}
                  </div>
                )}
              </div>
            ))}
            {esc.length > 15 && <div className="gr-hint">…and {esc.length - 15} more</div>}
          </Card>
        </div>
      )}

      <div className="gr-row">
        <div className="gr-seg" role="group" aria-label="Group by">
          <button type="button" onClick={() => setTrail([{ level: 'circle', label: 'All circles' }])} disabled={trail.length === 1 && trail[0].level === 'circle'}>By circle</button>
          <button type="button" onClick={() => setTrail([{ level: 'rm', label: 'All RMs' }])} disabled={trail.length === 1 && trail[0].level === 'rm'}>By RM</button>
        </div>
        <span className="gr-crumbs">
          {trail.map((t, i) => (
            <span key={i}>
              {i > 0 && ' › '}
              <a href="#" onClick={(ev) => (ev.preventDefault(), setTrail(trail.slice(0, i + 1)))}>{t.label}</a>
            </span>
          ))}
        </span>
      </div>

      <div className="gr-card-gap">
        <Card title={`All ${levelWord}, best first`} right={NEXT_LEVEL[view.level] ? <span className="cd-text">Click a row to look inside</span> : undefined}>
          <div className="gr-tablewrap">
            <table className="gr-table">
              <thead>
                <tr>
                  <th>#</th><th>{view.level === 'csp' ? 'CSP' : view.level === 'rm' ? 'RM' : view.level === 'district' ? 'District' : 'Circle'}</th>
                  <th className="r">{metric === 'commission' ? 'Commission' : 'Transactions'}</th><th className="r">Expected</th><th>Growth</th><th>Status</th>
                  {view.level !== 'csp' && <th className="r">CSPs</th>}
                </tr>
              </thead>
              <tbody>
                {data.nodes.map((n) => {
                  const st = STATUS[n.status];
                  const can = Boolean(NEXT_LEVEL[n.level]);
                  return (
                    <tr
                      key={`${n.level}-${n.node_key}`}
                      className={can ? 'click' : undefined}
                      onClick={() => drill(n)}
                      onKeyDown={can ? (ev) => { if (ev.key === 'Enter') drill(n); } : undefined}
                      tabIndex={can ? 0 : undefined}
                      data-testid="growth-row"
                    >
                      <td>{n.rank_in_parent}</td>
                      <td>
                        <div className="gr-person">
                          <span className="gr-av" style={{ background: avatarColor(n.node_name) }} aria-hidden="true">{initials(n.node_name)}</span>
                          <div><b>{n.node_name}</b>{n.level === 'csp' && <small>{n.node_key}{n.rm_name ? ` · ${n.rm_name}` : ''}</small>}</div>
                        </div>
                      </td>
                      <td className="r">{fmt(n.revenue)}</td>
                      <td className="r">{fmt(n.comparator)}</td>
                      <td style={{ minWidth: 170 }}>
                        <MeterRow label={pct(n.growth_pct)} value={Math.abs(n.growth_pct ?? 0)} max={maxAbs} tone={st.tone === 'mute' ? 'info' : st.tone} shown=" " />
                      </td>
                      <td><span className={`gr-pill ${st.tone}`}>{st.label}</span></td>
                      {view.level !== 'csp' && <td className="r">{n.child_count}</td>}
                    </tr>
                  );
                })}
                {data.nodes.length === 0 && (
                  <tr><td colSpan={7} className="cd-text">No scores yet for this month — use "Re-score now".</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default GrowthPage;
