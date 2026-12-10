import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Card } from '../../ui/cards';
import { MetricChart } from '../dashboard/components/MetricChart';
import '../../ui/cards.css';
import './campaigns.css';

type Scheme = 'apy' | 'pmjjby' | 'pmsby';
export interface Campaign { id: string; name: string; circle: string; dates: string[]; channels: string[]; status: 'draft' | 'active' | 'done' | 'cancelled'; targets: Record<Scheme, number>; created_at: number }
interface Preview { circle: string; csps: number; callable: number; not_callable: number; whatsapp_opted_in: number; messaged_in_last_7_days: number }
interface Circle { circle: string; csps: number; callable: number }
export interface Day { date: string; state: 'past' | 'today' | 'upcoming'; data_ready: boolean; csps: number; met_all: number | null; per_scheme: Record<Scheme, { target: number; done: number; credited: number }>; messaged: number; called: number }
export interface Behind { code: string; name: string; gap: number; days_met: number; done: Record<Scheme, number>; need: Record<Scheme, number>; reasons: string[] }
export interface Progress {
  campaign: Campaign; as_of: string | null; csps: number; headline: string; day_no: number; total_days: number; days: Day[];
  totals: Record<Scheme, { label: string; per_day: number; target: number; done: number; credited: number; pct: number | null }>;
  reach: { whatsapp_opted_in: number; with_phone: number; messaged_any: number; called_any: number; call_results: number };
  behind_count: number; on_track: number; behind: Behind[]; notes: string[];
}

const LABEL: Record<Scheme, string> = { apy: 'APY', pmjjby: 'PMJJBY', pmsby: 'PMSBY' };
const STATUS: Record<Campaign['status'], { label: string; tone: string }> = { draft: { label: 'Draft: nothing sent', tone: 'mute' }, active: { label: 'Running', tone: 'good' }, done: { label: 'Finished', tone: 'info' }, cancelled: { label: 'Cancelled', tone: 'bad' } };
const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;
const tomorrow = () => { const t = new Date(Date.now() + 5.5 * 3600e3 + 86400e3); return t.toISOString().slice(0, 10); };
const targetText = (t: Record<Scheme, number>) => (Object.keys(LABEL) as Scheme[]).filter((k) => t[k] > 0).map((k) => `${LABEL[k]} ${t[k]}`).join(', ');

/** The measured part of a campaign: each scheme against its target, day by day, whether CSPs were reached, and the CSPs behind with the reasons on a click. Shared by the Campaigns page and the Hierarchy. */
export function CampaignProgressBody({ prog }: { prog: Progress }) {
  const c = prog.campaign;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <h4 className="cp-h">Each scheme against its target</h4>
      <div className="cp-bars" data-testid="cp-bars">
        {(Object.keys(LABEL) as Scheme[]).filter((k) => c.targets[k] > 0).map((k) => {
          const t = prog.totals[k];
          return (
            <div key={k} className="cp-bar-row">
              <span className="cp-bar-label"><b>{LABEL[k]}</b> {t.per_day} a day each</span>
              <span className="cp-bar" role="img" aria-label={`${LABEL[k]} ${t.pct ?? 0}% of target`}><i style={{ width: `${Math.min(100, t.pct ?? 0)}%` }} /></span>
              <span className="cp-bar-num">{t.pct === null ? '—' : `${t.pct}%`}<small>{n0(t.credited)} of {n0(t.target)} counted</small></span>
            </div>
          );
        })}
      </div>

      <h4 className="cp-h">Day by day</h4>
      <div className="cp-days" data-testid="cp-days">
        {prog.days.map((d) => (
          <div key={d.date} className={`cp-day ${d.state}`}>
            <b>{dayLabel(d.date)}</b>
            <span className="cp-day-state">{d.state === 'today' ? 'today' : d.state === 'past' ? 'done' : 'ahead'}</span>
            <span className="cp-day-main">{d.data_ready ? <>{n0(d.met_all ?? 0)}<small> of {n0(d.csps)} met every target</small></> : <small>numbers arrive the morning after</small>}</span>
            <span className="cp-day-sub">{n0(d.messaged)} messaged · {n0(d.called)} called</span>
          </div>
        ))}
      </div>
      {prog.days.some((d) => d.data_ready) && (
        <MetricChart title="CSPs that met every target" xLabel="Campaign day" format={n0} height={200}
          series={[{ key: 'met', label: 'Met every target', color: '#17703f', points: prog.days.map((d, i) => ({ x: i + 1, y: d.data_ready ? d.met_all ?? 0 : NaN })).filter((p) => !Number.isNaN(p.y)) }, { key: 'all', label: `All ${prog.csps} CSPs`, color: '#8a97a6', dashed: true, points: prog.days.map((d, i) => ({ x: i + 1, y: d.csps })) }]} />
      )}

      <h4 className="cp-h">Were they reached?</h4>
      <div className="cp-facts" data-testid="cp-reach">
        <div><span>Opted in to WhatsApp</span><b>{n0(prog.reach.whatsapp_opted_in)}</b></div>
        <div><span>Have a phone number</span><b>{n0(prog.reach.with_phone)}</b></div>
        <div><span>Sent a message</span><b>{n0(prog.reach.messaged_any)}</b></div>
        <div><span>AI call handed over</span><b>{n0(prog.reach.called_any)}</b></div>
        <div className={prog.reach.called_any > 0 && prog.reach.call_results === 0 ? 'bad' : ''}><span>AI call results back</span><b>{n0(prog.reach.call_results)}</b></div>
      </div>
      {prog.reach.called_any > 0 && prog.reach.call_results === 0 && <p className="cp-warn" role="note">Calls have been handed to the voice platform but nothing has come back, so what CSPs said and agreed to is not recorded. The enrolment numbers above still show what they did.</p>}

      <h4 className="cp-h">CSPs behind ({n0(prog.behind_count)}) · on target ({n0(prog.on_track)})</h4>
      {prog.behind.length === 0 ? <p className="hn-note">{prog.days.some((d) => d.data_ready) ? 'Every CSP is on target so far.' : 'Nobody can be behind until the first day is counted.'}</p> : (
        <table className="hn-table" aria-label="CSPs behind target">
          <thead><tr><th>CSP</th><th>Short by</th><th>Days on target</th><th>Done against needed</th></tr></thead>
          <tbody>
            {prog.behind.map((b) => (
              <React.Fragment key={b.code}>
                <tr className="cp-click" onClick={() => setOpen(open === b.code ? null : b.code)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(open === b.code ? null : b.code); }} aria-expanded={open === b.code} data-testid={`behind-${b.code}`}>
                  <td><b>{b.name}</b><div className="hn-code">{b.code}</div></td>
                  <td className="hn-n">{b.gap}</td>
                  <td className="hn-n">{b.days_met}</td>
                  <td>{(Object.keys(LABEL) as Scheme[]).filter((k) => b.need[k] > 0).map((k) => `${LABEL[k]} ${b.done[k]}/${b.need[k]}`).join(' · ')}</td>
                </tr>
                {open === b.code && <tr><td colSpan={4}><ul className="cp-reasons" data-testid={`reasons-${b.code}`}>{b.reasons.map((r) => <li key={r}>{r}</li>)}</ul></td></tr>}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      )}
      {prog.notes.map((n) => <p key={n} className="hn-note">{n}</p>)}
    </>
  );
}

/**
 * Campaigns: a few days' push on named schemes for one circle's CSPs, through AI calls and messages, followed every day. A campaign is made as a draft, its reach is
 * shown, and only starting it schedules the calls and turns on the message line. Open one to see how far it has got and, for every CSP behind, the specific reasons.
 */
export function CampaignsPage() {
  const { businessId, picker } = useBusinessScope();
  const [list, setList] = useState<Campaign[] | null>(null);
  const [circles, setCircles] = useState<Circle[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [prog, setProg] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  // the form
  const [form, setForm] = useState({ name: '', circle: '', startDate: tomorrow(), days: 4, apy: 1, pmjjby: 2, pmsby: 3, whatsapp: true, ai_call: true });
  const [preview, setPreview] = useState<Preview | null>(null);

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<{ campaigns: Campaign[] }>('/org/campaigns', { query: { businessId } }).then((r) => setList(r.campaigns)).catch((e) => setError(e.message));
  }, [businessId]);
  useEffect(() => {
    setList(null); setSel(null); setProg(null); setError(null);
    if (!businessId) return;
    load();
    apiRequest<{ circles: Circle[] }>('/org/campaign/circles', { query: { businessId } }).then((r) => {
      setCircles(r.circles);
      setForm((f) => ({ ...f, circle: f.circle || (r.circles.find((c) => c.circle === 'Delhi') ? 'Delhi' : r.circles[0]?.circle ?? '') }));
    }).catch(() => undefined);
  }, [businessId, load]);
  useEffect(() => {
    setPreview(null);
    if (!businessId || !form.circle) return;
    let live = true;
    apiRequest<Preview>('/org/campaign/preview', { query: { businessId, circle: form.circle } }).then((r) => live && setPreview(r)).catch(() => undefined);
    return () => { live = false; };
  }, [businessId, form.circle]);
  useEffect(() => {
    setProg(null); setConfirm(false);
    if (!businessId || !sel) return;
    let live = true;
    apiRequest<Progress>('/org/campaign', { query: { businessId, id: sel } }).then((r) => live && setProg(r)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [businessId, sel, list]);

  const act = async (path: string, body: unknown, ok: string) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await apiRequest<{ campaign: Campaign; ai_call_days?: unknown[]; ai_call_days_skipped?: Array<{ date: string; reason: string }> }>(path, { method: 'POST', query: { businessId }, body: { businessId, ...(body as object) } });
      setNotice(ok + (r.ai_call_days_skipped && r.ai_call_days_skipped.length ? ` Skipped: ${r.ai_call_days_skipped.map((s) => `${dayLabel(s.date)} (${s.reason})`).join('; ')}.` : ''));
      load(); setSel(r.campaign.id); setConfirm(false);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const create = () => act('/org/campaign', {
    name: form.name, circle: form.circle, startDate: form.startDate, days: form.days, targets: { apy: form.apy, pmjjby: form.pmjjby, pmsby: form.pmsby },
    channels: [form.whatsapp ? 'whatsapp' : null, form.ai_call ? 'ai_call' : null].filter(Boolean),
  }, 'Saved as a draft. Nothing has been sent or scheduled yet.');

  const c = prog?.campaign;
  return (
    <div className="cd cd-light hn-page" data-testid="campaigns-page">
      <div className="cd-bar"><h1 className="hn-title">Campaigns</h1><span className="cd-bar-sub">a few days' push on named schemes for one circle, through AI calls and messages, followed every day</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {notice && <div className="cp-notice" role="status">{notice}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : (
        <>
          <Card title="New campaign" testid="cp-form" right={<span className="hn-note">saved as a draft first; nothing goes out until you start it</span>}>
            <div className="cp-form">
              <label>Name<input value={form.name} placeholder={`${form.circle || 'Circle'} ${form.days}-day campaign`} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>Circle<select value={form.circle} onChange={(e) => setForm({ ...form, circle: e.target.value })} aria-label="Circle">{circles.map((x) => <option key={x.circle} value={x.circle}>{x.circle} ({x.csps} CSPs)</option>)}</select></label>
              <label>First day<input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
              <label>Days<input type="number" min={1} max={14} value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} /></label>
            </div>
            <div className="cp-targets" role="group" aria-label="Target for every CSP, every day">
              <b>Every CSP, every day:</b>
              {(['apy', 'pmjjby', 'pmsby'] as Scheme[]).map((k) => <label key={k}>{LABEL[k]}<input type="number" min={0} max={50} value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} aria-label={`${LABEL[k]} per day`} /></label>)}
            </div>
            <div className="cp-channels" role="group" aria-label="How">
              <b>Worked through:</b>
              <label><input type="checkbox" checked={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.checked })} /> WhatsApp message each day</label>
              <label><input type="checkbox" checked={form.ai_call} onChange={(e) => setForm({ ...form, ai_call: e.target.checked })} /> AI call each day</label>
            </div>
            {preview && (
              <p className="cp-reach" data-testid="cp-preview">
                {form.circle} has <b>{n0(preview.csps)}</b> active CSPs: <b>{n0(preview.callable)}</b> can be phoned ({n0(preview.not_callable)} have no usable number), <b>{n0(preview.whatsapp_opted_in)}</b> opted in to WhatsApp, and <b>{n0(preview.messaged_in_last_7_days)}</b> were sent a message in the last 7 days.
              </p>
            )}
            <button type="button" className="cp-btn primary" disabled={busy || !form.circle || (!form.whatsapp && !form.ai_call)} onClick={create}>Save as draft</button>
          </Card>

          <Card title="Campaigns" testid="cp-list">
            {!list ? <div className="hn-empty">Loading…</div> : list.length === 0 ? <div className="hn-empty">No campaigns yet.</div> : (
              <ul className="cp-cards">
                {list.map((x) => (
                  <li key={x.id}>
                    <button type="button" className={`cp-card${sel === x.id ? ' on' : ''}`} onClick={() => setSel(sel === x.id ? null : x.id)} aria-pressed={sel === x.id} data-testid={`campaign-${x.id}`}>
                      <span className="cp-card-top"><b>{x.name}</b><span className={`cp-status ${STATUS[x.status].tone}`}>{STATUS[x.status].label}</span></span>
                      <span className="cp-card-sub">{x.circle} · {dayLabel(x.dates[0])} to {dayLabel(x.dates[x.dates.length - 1])} ({x.dates.length} days) · every CSP, every day: {targetText(x.targets)}</span>
                      <span className="cp-card-sub">{x.channels.map((ch) => (ch === 'ai_call' ? 'AI calls' : 'WhatsApp messages')).join(' + ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {sel && !prog && <Card><div className="hn-empty">Loading the campaign…</div></Card>}
          {prog && c && (
            <Card title={c.name} testid="cp-detail" right={<span className={`cp-status ${STATUS[c.status].tone}`}>{STATUS[c.status].label}</span>}>
              <p className="cp-headline" data-testid="cp-headline">{prog.headline}</p>
              <p className="hn-note">{c.circle} · {prog.csps} CSPs · day {Math.min(prog.day_no, prog.total_days)} of {prog.total_days} · every CSP, every day: {targetText(c.targets)} · numbers to {prog.as_of ? dayLabel(prog.as_of) : 'none yet'}. Updated daily; the dashboard database has each day the morning after.</p>

              {c.status === 'draft' && (
                <div className="cp-start" data-testid="cp-start">
                  {!confirm ? <button type="button" className="cp-btn primary" onClick={() => setConfirm(true)}>Start this campaign</button> : (
                    <div className="cp-confirm" role="alertdialog" aria-label="Confirm starting the campaign">
                      <p><b>This will contact real CSPs.</b> {c.channels.includes('ai_call') ? `It schedules an AI call day for each of the ${c.dates.length} days (${c.dates.map(dayLabel).join(', ')}), calls placed between 9 am and 7 pm. ` : ''}{c.channels.includes('whatsapp') ? `It also adds today's campaign target and progress to the daily scheme WhatsApp message of every ${c.circle} CSP on those days. ` : ''}Each message is checked against the dashboard database before it is sent.</p>
                      <div className="cp-row"><button type="button" className="cp-btn primary" disabled={busy} onClick={() => act('/org/campaign/activate', { id: c.id }, 'Started. The calls are scheduled and the message line starts on the first campaign day.')}>Yes, start it</button><button type="button" className="cp-btn" onClick={() => setConfirm(false)}>Not yet</button></div>
                    </div>
                  )}
                </div>
              )}
              {(c.status === 'draft' || c.status === 'active') && <button type="button" className="cp-btn danger" disabled={busy} onClick={() => act('/org/campaign/cancel', { id: c.id }, 'Cancelled. Calls that were already handed to the voice platform cannot be recalled.')}>Cancel the campaign</button>}

              <CampaignProgressBody prog={prog} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

export default CampaignsPage;
