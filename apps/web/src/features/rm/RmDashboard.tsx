import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PhoneActions } from './PhoneActions';
import {
  askQuestion,
  fetchCspDetail,
  fetchCsps,
  fetchHistory,
  fetchPlan,
  recordOutcome,
  type AskResponse,
  type CallStatus,
  type GrowthStatus,
  type RmCspDetail,
  type RmCspCard,
  type RmCspRow,
  type RmCspsResponse,
  type RmHistoryResponse,
  type RmPlanCall,
  type RmPlanResponse,
  recordCamp,
  type RmCamp,
  type CampStatus,
} from './api';
import { KpiCard } from '../../ui/cards';
import '../../ui/cards.css';
import './rm-dashboard.css';
import './rm-premium.css';

const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const NUM = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const formatInr = (n: number) => INR.format(n);

const PRIORITY_LABEL: Record<string, string> = { urgent: 'Call first', high: 'Important', normal: 'Call' };
const OUTCOME_LABEL: Record<CallStatus, string> = { open: 'Not marked', done: 'Spoke', promised: 'Will do', unreachable: 'Not reachable' };
const EARN_LABEL: Record<GrowthStatus, string> = { grow: 'Earning more', stable: 'Earning as usual', degrow: 'Earning less' };

function niceDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function StatusChip({ status }: { status: CallStatus }) {
  return <span className={`rm-chip rm-chip--${status}`}>{OUTCOME_LABEL[status]}</span>;
}

/* ---------------- Today ---------------- */

const inrFmt = new Intl.NumberFormat('en-IN');
const show = (v: number | string | null | undefined, suffix = '') => (v === null || v === undefined || v === '' ? '—' : `${typeof v === 'number' ? inrFmt.format(v) : v}${suffix}`);

/** The facts the RM needs beside the name, on the right of the call. */
function CspSide({ card }: { card: RmCspCard }) {
  const inactive = card.status !== null && card.status !== 'Active';
  return (
    <aside className="rm-call-side" data-testid="rm-call-side" aria-label="About this CSP">
      {card.reminder && (
        <div className={`rm-side-reminder ${card.reminder.overdue || card.reminder.kind === 'retry' ? 'rm-side-reminder--due' : ''}`} data-testid="rm-reminder">
          ⏰ {card.reminder.text}
        </div>
      )}
      <dl className="rm-side-list">
        <div><dt>City</dt><dd>{show(card.city)}</dd></div>
        <div><dt>Category</dt><dd>{show(card.category)}</dd></div>
        <div><dt>Terminal</dt><dd><span className={`rm-state ${inactive ? 'rm-state--off' : 'rm-state--on'}`}>{show(card.status)}</span></dd></div>
        <div><dt>Calls</dt><dd>{card.calls.this_month} this month · {card.calls.total} in all{card.calls.last ? ` (last ${card.calls.last.date}${card.calls.last.status ? `, ${card.calls.last.status}` : ''})` : ''}</dd></div>
        <div><dt>Last month's slab</dt><dd>{show(card.slab.last_month.slab)} <span className="rm-side-sub">({card.slab.last_month.month})</span></dd></div>
        <div><dt>This month</dt><dd>{card.slab.this_month.slab_now}{card.slab.this_month.distance ? ` — ${card.slab.this_month.distance.text}` : ''}</dd></div>
      </dl>
    </aside>
  );
}

/** Everything the sheet knows about one CSP, opened by clicking the name. */
function CspDetailsModal({ name, card, onClose }: { name: string; card: RmCspCard; onClose: () => void }) {
  const d = card.details;
  const rows: Array<[string, string]> = [
    [`Login days in ${d.month}`, show(d.login_days)],
    [`Transactions in ${d.month}`, show(d.transactions)],
    ['mATM transactions', show(d.matm_transactions)],
    ['Days without a transaction', show(d.inactivity_days)],
    ['Last login', show(d.last_login)],
    ['Accounts / balance', `${show(d.accounts)} / ${d.total_balance === null ? '—' : `₹${inrFmt.format(d.total_balance)}`}`],
    ['Phone', show(d.phone)],
    ['Branch', show(d.branch)],
    ['Branch email', show(d.branch_email)],
    ['AO', show(d.ao)],
    ['District Coordinator', show(d.district_coordinator)],
    ['mATM / passbook printer', `${show(d.mATM)} / ${show(d.passbook_printer)}`],
    ['Sheet priority', show(d.priority)],
    ['Sheet message', show(d.sheet_message)],
  ];
  return (
    <div className="rm-modal-back" role="dialog" aria-modal="true" aria-label={`${name} in detail`} onClick={onClose}>
      <div className="rm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="rm-modal-head"><h3>{name}</h3><button type="button" className="rm-link" aria-label="Close" onClick={onClose}>✕</button></div>
        <div className="rm-modal-sub">{show(card.city)} · {show(card.category)} · {show(card.status)}</div>
        <dl className="rm-side-list rm-side-list--wide">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
    </div>
  );
}

function CallRow({ call, onChange }: { call: RmPlanCall; onChange: (id: string, status: CallStatus, note?: string) => void }) {
  const [showDetails, setShowDetails] = useState(false);
  const [open, setOpen] = useState(call.status === 'open' && call.rank <= 3);
  const [note, setNote] = useState(call.note ?? '');
  const handled = call.status !== 'open';
  return (
    <li className={`rm-call-row rm-call-row--plan rm-call-row--${call.priority} ${handled ? 'rm-call-row--handled' : ''}`} data-testid="rm-call-row">
      <div className="rm-call-lead">
        <div className="rm-rank" aria-hidden="true">{call.rank}</div>
        <div className={`rm-priority rm-priority--${call.priority}`}>{PRIORITY_LABEL[call.priority] ?? call.priority}</div>
      </div>
      <div className="rm-call-main">
        <div className="rm-call-name">
          {call.rank}.{' '}
          {call.card ? <button type="button" className="rm-name-link" data-testid="rm-name-link" onClick={() => setShowDetails(true)}>{call.name}</button> : call.name}
        </div>
        <div className="rm-call-topic">{call.reasons[0]}</div>
        {call.card && (
          <div className="rm-chips" aria-label="About this CSP">
            {call.card.city && <span className="rm-pill">📍 {call.card.city}</span>}
            {call.card.category && <span className="rm-pill">{call.card.category}</span>}
            {call.card.status && <span className={`rm-pill ${call.card.status === 'Active' ? 'rm-pill--on' : 'rm-pill--off'}`}>{call.card.status}</span>}
            {call.potential_inr > 0 && <span className="rm-pill rm-pill--gold">Could add {formatInr(call.potential_inr)} a month</span>}
          </div>
        )}
        {call.sheet_call && (
          <div className="rm-sheet-called" data-testid="rm-sheet-called">
            ✓ Called today{call.sheet_call.status ? ` — ${call.sheet_call.status}` : ''}
            {call.sheet_call.owner ? ` by ${call.sheet_call.owner}` : ''}
            {call.sheet_call.remarks ? ` (“${call.sheet_call.remarks}”)` : ''}
          </div>
        )}
        <PhoneActions phone={call.phone} />
        <button type="button" className="rm-link" onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'What to say'}
        </button>
        {open && (
          <div className="rm-script" data-testid="rm-script">
            <ul>
              {call.talk_points.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
            <div className="rm-opening">“{call.opening_line}”</div>
          </div>
        )}
        <div className="rm-outcomes">
          {(['done', 'promised', 'unreachable'] as CallStatus[]).map((st) => (
            <button key={st} type="button" className={`rm-outcome rm-outcome--${st} ${call.status === st ? 'rm-outcome--on' : ''}`} onClick={() => onChange(call.id, call.status === st ? 'open' : st, note)}>
              {OUTCOME_LABEL[st]}
            </button>
          ))}
        </div>
        {handled && (
          <input
            className="rm-note"
            type="text"
            value={note}
            placeholder="What did they say? (optional)"
            aria-label={`Note for ${call.name}`}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => onChange(call.id, call.status, note)}
          />
        )}
      </div>
      {call.card && <CspSide card={call.card} />}
      {showDetails && call.card && <CspDetailsModal name={call.name} card={call.card} onClose={() => setShowDetails(false)} />}
    </li>
  );
}

function Ring({ pct, size = 96 }: { pct: number; size?: number }) {
  const r = (size - 12) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${pct}% of today's calls marked`} className="rm-ring">
      <circle cx={size / 2} cy={size / 2} r={r} className="rm-ring-bg" />
      <circle cx={size / 2} cy={size / 2} r={r} className="rm-ring-fg" strokeDasharray={`${(c * pct) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" className="rm-ring-text">{pct}%</text>
    </svg>
  );
}

type CallFilter = 'all' | 'first' | 'open' | 'called';

/* ---------------- Camps near other CSPs ---------------- */

function CampRow({ camp, today }: { camp: RmCamp; today: boolean }) {
  const [status, setStatus] = useState<CampStatus>(camp.status);
  const [accounts, setAccounts] = useState(camp.accounts == null ? '' : String(camp.accounts));
  const [enrolments, setEnrolments] = useState(camp.enrolments == null ? '' : String(camp.enrolments));
  const [error, setError] = useState<string | null>(null);
  const save = async (next: CampStatus) => {
    setError(null);
    try {
      await recordCamp(camp.id, next, accounts === '' ? null : Number(accounts), enrolments === '' ? null : Number(enrolments));
      setStatus(next);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <li className="rm-camp" data-testid="rm-camp">
      <div className="rm-camp-head">
        <strong>{camp.csp_name ?? camp.external_ref}</strong>
        {camp.standing === 'weak' && <span className="rm-camp-weak">needs customers</span>}
        {camp.phone && <a href={`tel:${camp.phone}`} className="rm-camp-call">Call</a>}
      </div>
      <div className="rm-camp-place">📍 {camp.place}{camp.near ? ` · near ${camp.near}` : ''}{camp.km != null ? ` · ${camp.km.toFixed(1)} km` : ''}</div>
      <div className="rm-camp-push">Push: {camp.push}</div>
      <div className="rm-camp-task">{camp.task}</div>
      {today && (
        <div className="rm-camp-result">
          <label>Accounts <input inputMode="numeric" value={accounts} onChange={(e) => setAccounts(e.target.value.replace(/\D/g, ''))} aria-label="Accounts opened at the camp" /></label>
          <label>Insurance / APY <input inputMode="numeric" value={enrolments} onChange={(e) => setEnrolments(e.target.value.replace(/\D/g, ''))} aria-label="Insurance and APY at the camp" /></label>
          <button type="button" onClick={() => void save('done')} className={status === 'done' ? 'is-on' : ''}>Held</button>
          <button type="button" onClick={() => void save('skipped')} className={status === 'skipped' ? 'is-on' : ''}>Not held</button>
        </div>
      )}
      {error && <div className="rm-camp-error" role="alert">{error}</div>}
    </li>
  );
}

function CampsCard({ camps }: { camps: NonNullable<RmPlanResponse['camps']> }) {
  if (!camps.today.length && !camps.tomorrow.length) return null;
  return (
    <section className="rm-card" data-testid="rm-camps">
      <div className="rm-card-head"><h2>Camps near other CSPs</h2></div>
      <p className="rm-revenue-sub">Our CSP sets up near another bank's CSP point to bring that area's customers to us. Check with the CSP that cash, a charged device, forms and the banner are ready.</p>
      {camps.today.length > 0 && (<><h3 className="rm-camp-when">Today</h3><ul className="rm-camp-list">{camps.today.map((c) => <CampRow key={c.id} camp={c} today />)}</ul></>)}
      {camps.tomorrow.length > 0 && (<><h3 className="rm-camp-when">Next working day: call them today</h3><ul className="rm-camp-list">{camps.tomorrow.map((c) => <CampRow key={c.id} camp={c} today={false} />)}</ul></>)}
    </section>
  );
}

function TodayTab({ plan, onChange }: { plan: RmPlanResponse; onChange: (id: string, status: CallStatus, note?: string) => void }) {
  const t = plan.target;
  const [filter, setFilter] = useState<CallFilter>('all');
  const handled = plan.calls.filter((c) => c.status !== 'open').length;
  const spoke = plan.calls.filter((c) => c.status === 'done').length;
  const sheetCalled = plan.calls.filter((c) => c.sheet_call).length;
  const pct = plan.calls.length ? Math.round((handled / plan.calls.length) * 100) : 0;
  const monthPct = t ? Math.min(100, Math.round((t.mtd_txns / Math.max(1, t.monthly_target_txns)) * 100)) : 0;
  const shown = plan.calls.filter((c) => (filter === 'first' ? c.priority === 'urgent' : filter === 'open' ? c.status === 'open' : filter === 'called' ? Boolean(c.sheet_call) : true));
  const FILTERS: Array<[CallFilter, string, number]> = [
    ['all', 'All', plan.calls.length],
    ['first', 'Call first', plan.calls.filter((c) => c.priority === 'urgent').length],
    ['open', 'Not marked', plan.calls.length - handled],
    ['called', 'Called today', sheetCalled],
  ];
  return (
    <>
      <section className="rm-hero" data-testid="rm-today">
        {!plan.is_working_day && (
          <div className="rm-rest" data-testid="rm-rest-day">
            {niceDate(plan.date)} is a rest day ({plan.rest_reason}). No calls today
            {plan.next_working_day ? ` — next working day is ${niceDate(plan.next_working_day)}` : ''}.
          </div>
        )}
        {!plan.generated ? (
          <div className="rm-revenue-sub" data-testid="rm-plan-pending">
            Today's plan is prepared after the morning data sync (about 11:40 AM). Check back then.
          </div>
        ) : (
          t && (
            <div className="rm-hero-grid">
              <div className="rm-hero-main">
                <div className="rm-revenue-label">{plan.is_working_day ? "Today's target" : 'Target for the next working day'}</div>
                <div className="rm-revenue-amount" data-testid="rm-daily-target">
                  {NUM.format(t.daily_target_txns)} transactions
                </div>
                <div className="rm-hero-sub">≈ {formatInr(t.daily_target_inr)} of commission a day, across your {t.csp_count} CSPs</div>
                <div className="rm-month">
                  <div className="rm-month-head"><span>This month</span><b>{monthPct}%</b></div>
                  <div className="rm-progress-track"><div className="rm-progress-fill" style={{ width: `${monthPct}%` }} /></div>
                  <div className="rm-revenue-sub">
                    {NUM.format(t.mtd_txns)} of {NUM.format(t.monthly_target_txns)} transactions. {t.working_days_left} working day{t.working_days_left === 1 ? '' : 's'} left of {t.working_days_in_month}; Sundays and holidays are not counted.
                  </div>
                </div>
              </div>
              <div className="rm-hero-ring">
                <Ring pct={pct} />
                <div className="rm-ring-label">{handled} of {plan.calls.length} calls marked</div>
              </div>
            </div>
          )
        )}
      </section>

      {plan.is_working_day && plan.generated && (
        <div className="cd cd-light rm-kpis" data-testid="rm-kpis">
          <KpiCard icon="📞" label="Calls to make" value={plan.calls.length} badge="Today" badgeTone="info" sub={`${plan.calls.filter((c) => c.priority === 'urgent').length} to call first`} />
          <KpiCard icon="✅" label="Marked so far" value={handled} badge={`${pct}%`} badgeTone={pct >= 50 ? 'good' : 'warn'} sub={`${spoke} spoke`} />
          <KpiCard icon="📋" label="Already called" value={sheetCalled} badge="Calling Sheet" badgeTone="good" sub="refreshed every hour" />
          <KpiCard icon="⏳" label="Still to do" value={plan.calls.length - handled} badge={plan.calls.length - handled === 0 ? 'All done' : 'To go'} badgeTone={plan.calls.length - handled === 0 ? 'good' : 'warn'} sub="not marked yet" />
        </div>
      )}

      {plan.camps && <CampsCard camps={plan.camps} />}

      {plan.is_working_day && plan.generated && (
        <section className="rm-card rm-list-card" data-testid="rm-call-list">
          <div className="rm-section-head">
            <h2>Call these CSPs today</h2>
            <span className="rm-count-pill">
              {handled}/{plan.calls.length}
            </span>
          </div>
          {plan.calls.length > 0 && (
            <>
              <div className="rm-legend" aria-label="Colour guide">
                <span className="rm-dot rm-dot--urgent" /> Call first <span className="rm-dot rm-dot--high" /> Important <span className="rm-dot rm-dot--normal" /> Call
              </div>
              <div className="rm-filters" role="group" aria-label="Show">
                {FILTERS.map(([k, label, n]) => (
                  <button key={k} type="button" className={`rm-filter ${filter === k ? 'rm-filter--on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                    {label} <span>{n}</span>
                  </button>
                ))}
              </div>
              <div className="rm-daybar" aria-label="Calls marked today">
                <div className="rm-daybar-fill" style={{ width: `${pct}%` }} />
                <span>
                  {handled} marked · {spoke} spoke · {sheetCalled} called (from the Calling Sheet)
                </span>
              </div>
            </>
          )}
          {plan.calls.length === 0 ? (
            <div className="rm-empty">No calls today — all your CSPs are doing fine.</div>
          ) : shown.length === 0 ? (
            <div className="rm-empty">Nothing here. Try another filter.</div>
          ) : (
            <ul className="rm-call-list">
              {shown.map((call) => (
                <CallRow key={call.id} call={call} onChange={onChange} />
              ))}
            </ul>
          )}
          {plan.calls.length > 0 && (
            <div className="rm-revenue-sub">
              Mark every call. Tomorrow's list uses your answers: people you spoke to are left alone for a few days, “Will do” gets a follow-up call, and “Not reachable” is tried again.
            </div>
          )}
        </section>
      )}
    </>
  );
}

/* ---------------- History ---------------- */

function HistoryTab({ data }: { data: RmHistoryResponse | null }) {
  const [openDay, setOpenDay] = useState<string | null>(null);
  if (!data) return <div className="rm-loading">Loading history…</div>;
  const m = data.month;
  return (
    <>
      <section className="rm-card" data-testid="rm-month-summary">
        <div className="rm-section-head">
          <h2>This month</h2>
        </div>
        <div className="rm-stats">
          <div className="rm-stat"><b>{m.total}</b><span>calls planned</span></div>
          <div className="rm-stat"><b>{m.handled}</b><span>marked</span></div>
          <div className="rm-stat rm-stat--good"><b>{m.spoke}</b><span>spoke</span></div>
          <div className="rm-stat"><b>{m.will_do}</b><span>will do</span></div>
          <div className="rm-stat rm-stat--bad"><b>{m.unreachable}</b><span>not reachable</span></div>
        </div>
      </section>

      <section className="rm-card" data-testid="rm-history">
        <div className="rm-section-head">
          <h2>Past days</h2>
        </div>
        {data.days.length === 0 && <div className="rm-empty">No history yet — it builds up as you mark your calls.</div>}
        {data.days.map((d) => (
          <div key={d.date} className="rm-day">
            <button type="button" className="rm-day-head" onClick={() => setOpenDay(openDay === d.date ? null : d.date)} aria-expanded={openDay === d.date}>
              <b>{niceDate(d.date)}</b>
              <span className="rm-day-sum">
                {d.handled}/{d.total} marked · {d.spoke} spoke · {d.will_do} will do · {d.unreachable} not reachable
              </span>
            </button>
            {openDay === d.date && (
              <ul className="rm-hist-list">
                {d.calls.map((c) => (
                  <li key={c.id}>
                    <div className="rm-hist-top">
                      <b>{c.name}</b>
                      <StatusChip status={c.status} />
                    </div>
                    {c.note && <div className="rm-hist-note">“{c.note}”</div>}
                    {!c.note && c.reason && <div className="rm-hist-reason">{c.reason}</div>}
                    <PhoneActions phone={c.phone} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

/* ---------------- My CSPs ---------------- */

type Filter = 'all' | 'less' | 'notcalled';

function CspRowView({ csp, open, onToggle }: { csp: RmCspRow; open: boolean; onToggle: () => void }) {
  const [detail, setDetail] = useState<RmCspDetail | null>(null);
  useEffect(() => {
    if (!open || detail) return;
    const c = new AbortController();
    fetchCspDetail(csp.external_ref, c.signal).then(setDetail).catch(() => undefined);
    return () => c.abort();
  }, [open, detail, csp.external_ref]);
  const lc = csp.last_contact;
  return (
    <li className="rm-csp">
      <button type="button" className="rm-csp-head" onClick={onToggle} aria-expanded={open}>
        <div>
          <b>{csp.name}</b>
          <div className="rm-csp-sub">
            {csp.earnings_status ? <span className={`rm-trend rm-trend--${csp.earnings_status}`}>{EARN_LABEL[csp.earnings_status]}</span> : null}
            {csp.declining_two_months ? <span className="rm-flag"> · down two months in a row</span> : null}
          </div>
          <div className="rm-csp-sub">{lc ? `Last contact ${niceDate(lc.date)} — ${OUTCOME_LABEL[lc.status]}` : 'Not contacted yet'}</div>
        </div>
        <span className="rm-chev">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="rm-csp-body">
          <PhoneActions phone={csp.phone} />
          <div className="rm-csp-facts">
            {csp.earned_inr !== null && csp.usual_inr !== null && (
              <div>
                Earned {formatInr(csp.earned_inr)} last month; usually {formatInr(csp.usual_inr)}.
              </div>
            )}
            {csp.month_txns !== null && csp.expected_txns !== null && (
              <div>
                This month: {NUM.format(csp.month_txns)} transactions; about {NUM.format(csp.expected_txns)} expected by now.
              </div>
            )}
          </div>
          <div className="rm-csp-histhead">Your calls</div>
          {!detail && <div className="rm-loading">Loading…</div>}
          {detail && detail.history.length === 0 && <div className="rm-empty">No calls planned for this CSP yet.</div>}
          {detail && (
            <ul className="rm-hist-list">
              {detail.history.map((h) => (
                <li key={h.date}>
                  <div className="rm-hist-top">
                    <b>{niceDate(h.date)}</b>
                    <StatusChip status={h.status} />
                  </div>
                  {h.note ? <div className="rm-hist-note">“{h.note}”</div> : h.reason ? <div className="rm-hist-reason">{h.reason}</div> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function CspsTab({ data }: { data: RmCspsResponse | null }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openRef, setOpenRef] = useState<string | null>(null);
  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.csps.filter((c) => {
      if (needle && !c.name.toLowerCase().includes(needle) && !c.external_ref.toLowerCase().includes(needle)) return false;
      if (filter === 'less') return c.earnings_status === 'degrow';
      if (filter === 'notcalled') return !c.last_contact;
      return true;
    });
  }, [data, q, filter]);
  if (!data) return <div className="rm-loading">Loading your CSPs…</div>;
  const chip = (f: Filter, label: string) => (
    <button type="button" className={`rm-filter ${filter === f ? 'rm-filter--on' : ''}`} onClick={() => setFilter(f)}>
      {label}
    </button>
  );
  return (
    <section className="rm-card" data-testid="rm-csps">
      <div className="rm-section-head">
        <h2>My CSPs</h2>
        <span className="rm-count-pill">{data.csps.length}</span>
      </div>
      <input className="rm-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or code" aria-label="Search your CSPs" />
      <div className="rm-filters">
        {chip('all', 'All')}
        {chip('less', 'Earning less')}
        {chip('notcalled', 'Not contacted yet')}
      </div>
      {rows.length === 0 && <div className="rm-empty">No CSPs match.</div>}
      <ul className="rm-csp-list">
        {rows.map((c) => (
          <CspRowView key={c.external_ref} csp={c} open={openRef === c.external_ref} onToggle={() => setOpenRef(openRef === c.external_ref ? null : c.external_ref)} />
        ))}
      </ul>
    </section>
  );
}

/* ---------------- Ask ---------------- */

interface ChatItem {
  id: number;
  mine?: string;
  reply?: AskResponse;
  error?: string;
}

const STARTERS = ['Gajender Singh ki kamai kitni hai?', 'Which of my CSPs have not done any transaction this month?', 'Kaun kam kama raha hai?', 'How many calls are pending today?'];

function AskTab() {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastRef, setLastRef] = useState<string | null>(null);
  const endRef = React.useRef<HTMLDivElement | null>(null);

  const send = useCallback(
    async (q: string) => {
      const question = q.trim();
      if (!question || busy) return;
      const id = Date.now();
      setItems((xs) => [...xs, { id, mine: question }]);
      setText('');
      setBusy(true);
      try {
        const reply = await askQuestion(question, lastRef);
        if (reply.csp) setLastRef(reply.csp.external_ref);
        setItems((xs) => [...xs, { id: id + 1, reply }]);
      } catch (e) {
        setItems((xs) => [...xs, { id: id + 1, error: e instanceof Error ? e.message : 'Something went wrong.' }]);
      } finally {
        setBusy(false);
      }
    },
    [busy, lastRef]
  );

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [items]);

  return (
    <section className="rm-card rm-ask" data-testid="rm-ask">
      <div className="rm-section-head">
        <h2>Ask about a CSP</h2>
      </div>
      <div className="rm-revenue-sub">Type in your own words, in English or Hinglish. Answers come from your real data, only for your CSPs.</div>

      {items.length === 0 && (
        <div className="rm-chips">
          {STARTERS.map((s) => (
            <button key={s} type="button" className="rm-chipbtn" onClick={() => void send(s)}>
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="rm-chat" aria-live="polite">
        {items.map((it) =>
          it.mine ? (
            <div key={it.id} className="rm-msg rm-msg--me">
              {it.mine}
            </div>
          ) : (
            <div key={it.id} className="rm-msg rm-msg--bot" data-testid="rm-answer">
              {it.error && <div className="rm-error">{it.error}</div>}
              {it.reply && (
                <>
                  {it.reply.csp && (
                    <div className="rm-answer-who">
                      {it.reply.csp.name} · {it.reply.csp.external_ref}
                    </div>
                  )}
                  {it.reply.answer.map((sec, i) => (
                    <div key={i} className="rm-answer-sec">
                      <div className="rm-answer-head">{sec.heading}</div>
                      {sec.lines.map((l, j) => (
                        <p key={j}>{l}</p>
                      ))}
                    </div>
                  ))}
                  {it.reply.data_note && <div className="rm-answer-note">{it.reply.data_note}</div>}
                  {it.reply.facts && (
                    <details className="rm-facts">
                      <summary>Show the data behind this answer</summary>
                      <pre>{JSON.stringify(it.reply.facts, null, 2)}</pre>
                    </details>
                  )}
                  {it.reply.suggestions && it.reply.suggestions.length > 0 && (
                    <div className="rm-chips">
                      {it.reply.suggestions.map((s) => (
                        <button key={s} type="button" className="rm-chipbtn" onClick={() => void send(s)}>
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )
        )}
        {busy && <div className="rm-msg rm-msg--bot">Looking it up…</div>}
        <div ref={endRef} />
      </div>

      <form
        className="rm-askbar"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Asha Devi ka phone number" aria-label="Ask a question about a CSP" data-testid="rm-ask-input" />
        <button type="submit" disabled={busy || !text.trim()} data-testid="rm-ask-send">
          Ask
        </button>
      </form>
    </section>
  );
}

/**
 * The RM's own app: Today (target + whom to call and what to say), History (every
 * past day's calls with the outcome and note, plus the month's tally) and My CSPs
 * (search and see each CSP's earnings and the full call history). Everything is
 * the RM's own data only; nothing is estimated when it is missing.
 */
export function RmDashboard({ onSignOut }: { onSignOut: () => void }) {
  const [tab, setTab] = useState<'today' | 'history' | 'csps' | 'ask'>('today');
  const [plan, setPlan] = useState<RmPlanResponse | null>(null);
  const [history, setHistory] = useState<RmHistoryResponse | null>(null);
  const [csps, setCsps] = useState<RmCspsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchPlan(undefined, controller.signal)
      .then(setPlan)
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, []);

  // History and CSPs load when their tab is first opened (and History refreshes each time, so a
  // call marked on Today shows up straight away).
  useEffect(() => {
    if (tab === 'history') fetchHistory().then(setHistory).catch((e) => setError(e.message));
    if (tab === 'csps' && !csps) fetchCsps().then(setCsps).catch((e) => setError(e.message));
  }, [tab, csps]);

  const setOutcome = useCallback((id: string, status: CallStatus, note?: string) => {
    setPlan((p) => (p ? { ...p, calls: p.calls.map((c) => (c.id === id ? { ...c, status, note: note ?? c.note } : c)) } : p));
    setCsps(null); // last-contact info is now stale; reload next time the tab opens
    recordOutcome(id, status, note).catch((e) => setError(e.message));
  }, []);

  const TabButton = ({ id, label, icon }: { id: 'today' | 'history' | 'csps' | 'ask'; label: string; icon: string }) => (
    <button type="button" role="tab" aria-selected={tab === id} className={`rm-tab ${tab === id ? 'rm-tab--on' : ''}`} onClick={() => setTab(id)} data-testid={`rm-tab-${id}`}>
      <span className="rm-tab-ico" aria-hidden="true">{icon}</span>
      {label}
    </button>
  );

  return (
    <div className="rm-shell rm-premium rm-layout">
      <aside className="rm-side-nav">
        <header className="rm-header rm-topbar">
          <div className="rm-brand">
            <span className="rm-logo" aria-hidden="true">T</span>
            <div>
              <div className="rm-eyebrow">TARA · RM Portal</div>
              <h1>Namaste, {plan?.rm_name ?? '…'}</h1>
              {plan && <div className="rm-date">{niceDate(plan.date)}</div>}
            </div>
          </div>
        </header>

        <nav className="rm-tabs" role="tablist" aria-orientation="vertical">
          <TabButton id="today" label="Today" icon="📞" />
          <TabButton id="history" label="History" icon="🗓️" />
          <TabButton id="csps" label="My CSPs" icon="👥" />
          <TabButton id="ask" label="Ask" icon="💬" />
        </nav>

        <button type="button" className="rm-signout" onClick={onSignOut} data-testid="rm-signout">
          Sign out
        </button>
      </aside>

      <main className="rm-main">
        {error && (
          <div className="rm-error" role="alert" data-testid="rm-error">
            {error}
          </div>
        )}
        {loading && tab === 'today' && <div className="rm-loading">Loading today's plan…</div>}

        {tab === 'today' && plan && <TodayTab plan={plan} onChange={setOutcome} />}
        {tab === 'history' && <HistoryTab data={history} />}
        {tab === 'csps' && <CspsTab data={csps} />}
        {tab === 'ask' && <AskTab />}
      </main>
    </div>
  );
}

export default RmDashboard;
