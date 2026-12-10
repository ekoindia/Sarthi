import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Card } from '../../ui/cards';
import '../../ui/cards.css';
import './insights.css';

type Effect = 'raise' | 'lower' | 'none';
interface Scenario { key: string; title: string; severity: 'high' | 'medium' | 'low'; effect: Effect; effect_words: string; means: string; count: number; csps: number; share_pct: number; asks: number }
interface Example { code: string; name: string; product: string; severity: string; assessment: string; evidence: string[]; also: string[]; recommendation: string | null; at: number }
interface Insights {
  available: boolean; preview?: boolean; as_of: number | null; diagnoses: number; csps_reviewed: number;
  summary: { push: number; step_back: number; needs_person: number; nothing: number };
  scenarios: Scenario[]; examples?: Example[];
}

const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const EFFECT: Record<Effect, { label: string; tone: string; what: string }> = {
  raise: { label: 'Pushes it', tone: 'good', what: 'raises this scheme in the CSP\'s own order, so its daily message is about it' },
  lower: { label: 'Steps back', tone: 'warn', what: 'eases off this scheme so the CSP is not pushed where it will not help' },
  none: { label: 'Needs a person', tone: 'info', what: 'no message can fix it: a call, a visit or a check is what is needed' },
};
const when = (ms: number | null) => { if (!ms) return 'never'; const h = Math.max(0, Math.round((Date.now() - ms) / 3600e3)); return h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`; };

/**
 * What the Insights agent found today: every situation it knows, how many CSP schemes are in each, what it means and what it asks for, and, on a click, the CSPs in it with
 * the numbers each was judged on. It is read once a day from the CSPs' own daily numbers, with no AI in it, so the same facts always give the same finding.
 */
export function InsightsPage() {
  const { businessId, picker } = useBusinessScope();
  const [d, setD] = useState<Insights | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [ex, setEx] = useState<Example[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [only, setOnly] = useState<'all' | Effect>('all');

  useEffect(() => {
    setD(null); setSel(null); setError(null);
    if (!businessId) return;
    let live = true;
    apiRequest<Insights>('/org/insights', { query: { businessId } }).then((r) => live && setD(r)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [businessId]);
  useEffect(() => {
    setEx(null);
    if (!businessId || !sel) return;
    let live = true;
    apiRequest<Insights>('/org/insights', { query: { businessId, scenario: sel } }).then((r) => live && setEx(r.examples ?? [])).catch(() => live && setEx([]));
    return () => { live = false; };
  }, [businessId, sel]);

  const cur = d?.scenarios.find((s) => s.key === sel);
  const shown = (d?.scenarios ?? []).filter((s) => only === 'all' || s.effect === only);
  return (
    <div className="cd cd-light hn-page" data-testid="insights-page">
      <div className="cd-bar"><h1 className="hn-title">Insights</h1><span className="cd-bar-sub">what the agent found about every CSP's every scheme, and what it asks for</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : !d ? <Card><div className="hn-empty">Loading…</div></Card> : !d.available ? <Card><div className="hn-empty">The review has not written any findings yet. It runs once a day.</div></Card> : (
        <>
          {d.preview && <div className="in-preview" role="note" data-testid="in-preview"><b>Preview.</b> Worked out just now from today's numbers. Nothing here has been applied to any plan yet: the daily review writes these findings and applies what they ask for, at about 10:30 IST.</div>}
          <section className="in-strip" data-testid="in-summary">
            <div><span>CSPs reviewed</span><b>{n0(d.csps_reviewed)}</b><small>{n0(d.diagnoses)} schemes judged · {when(d.as_of)}</small></div>
            <div className="good"><span>Pushed</span><b>{n0(d.summary.push)}</b><small>asks for a push on that scheme</small></div>
            <div className="warn"><span>Eased off</span><b>{n0(d.summary.step_back)}</b><small>asks to stop pushing there</small></div>
            <div className="info"><span>Need a person</span><b>{n0(d.summary.needs_person)}</b><small>a message cannot fix these</small></div>
            <div><span>Nothing to do</span><b>{n0(d.summary.nothing)}</b><small>on track, ahead, or just a dip</small></div>
          </section>

          <div className="in-filter" role="group" aria-label="Show">
            {([['all', 'Everything'], ['raise', 'Pushes it'], ['lower', 'Steps back'], ['none', 'Needs a person']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)}>{l}</button>
            ))}
          </div>

          <div className="in-grid" role="list">
            {shown.map((s) => (
              <button key={s.key} type="button" role="listitem" className={`in-card ${s.severity}${sel === s.key ? ' on' : ''}${s.count === 0 ? ' none' : ''}`} aria-pressed={sel === s.key} onClick={() => setSel(sel === s.key ? null : s.key)} data-testid={`scenario-${s.key}`}>
                <span className="in-card-top"><span className={`in-sev ${s.severity}`}>{s.severity}</span><span className={`in-effect ${EFFECT[s.effect].tone}`}>{EFFECT[s.effect].label}</span></span>
                <b className="in-title">{s.title}</b>
                <span className="in-count">{n0(s.count)}<small> scheme{s.count === 1 ? '' : 's'} · {n0(s.csps)} CSP{s.csps === 1 ? '' : 's'}</small></span>
                <span className="in-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, s.share_pct * 2)}%` }} /></span>
                <span className="in-means">{s.means}</span>
              </button>
            ))}
          </div>

          {cur && (
            <Card title={`${cur.title}: the CSPs in it`} testid="in-detail" right={<span className={`in-effect ${EFFECT[cur.effect].tone}`}>{EFFECT[cur.effect].label}</span>}>
              <p className="in-what"><b>What it means.</b> {cur.means} <b>What it does.</b> It {EFFECT[cur.effect].what}.</p>
              {!ex ? <div className="hn-empty">Loading…</div> : ex.length === 0 ? <div className="hn-empty">No CSP is in this situation today.</div> : (
                <table className="hn-table" aria-label={`CSPs in ${cur.title}`}>
                  <thead><tr><th>CSP</th><th>Scheme</th><th>What it found</th><th>The numbers it rests on</th><th>What it asks for</th></tr></thead>
                  <tbody>
                    {ex.map((e) => (
                      <tr key={`${e.code}|${e.product}`} data-testid={`example-${e.code}`}>
                        <td><b>{e.name}</b><div className="hn-code">{e.code}</div></td>
                        <td>{e.product}</td>
                        <td>{e.assessment}</td>
                        <td><ul className="in-ev">{e.evidence.map((v) => <li key={v}>{v}</li>)}</ul>{e.also.length > 0 && <div className="hn-sub">Also: {e.also.map((a) => d.scenarios.find((s) => s.key === a)?.title ?? a).join(', ')}</div>}</td>
                        <td>{e.recommendation ?? <span className="hn-note">Nothing to send</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {cur.count > 40 && <p className="hn-note">Showing the 40 most urgent of {n0(cur.count)}.</p>}
            </Card>
          )}
        </>
      )}
    </div>
  );
}

export default InsightsPage;
