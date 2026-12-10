import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ListHeader } from '../entities/components/ListHeader';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { getMessageLog, getMessageLogDetail } from './api/dashboard';
import { Badge, KpiCard } from '../../ui/cards';
import '../../ui/cards.css';
import type { MessageLogDetail, MessageLogResponse, MessageLogRow, MessageLogSource } from './types';

const SOURCE_OPTIONS: Array<{ value: '' | MessageLogSource; label: string }> = [
  { value: '', label: 'All agents' },
  { value: 'nudge', label: 'Ordinary nudge' },
  { value: 'scheme_digest', label: 'SARA (scheme digest)' },
  { value: 'rural_commission', label: 'Eric (rural commission)' },
  { value: 'inactivity_checkin', label: 'E.Y.E.S (inactivity check-in)' },
  { value: 'inactivity_escalation', label: 'E.Y.E.S (inactivity escalation)' },
  { value: 'login_day_call', label: 'Login Day calls (voice AI)' },
  { value: 'workspace_invite', label: 'Workspace invitations' },
];

function statusPill(status: string) {
  const cls = status === 'sent' ? 'efd-st-verified' : 'efd-st-failed';
  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {status === 'sent' ? 'Sent' : 'Failed'}
    </span>
  );
}

function channelLabel(channel: string) {
  return channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'Email' : channel === 'call' ? 'Phone call' : channel;
}

const initials = (name: string | null) => (name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const AVATAR_TONES = ['#0a84c6', '#12905a', '#d9730d', '#7a5af8', '#d7373c', '#0e9aa7'];
const avatarColor = (key: string) => AVATAR_TONES[[...key].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATAR_TONES.length];

function fmtTime(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

const SOURCE_LABELS: Record<string, string> = {
  nudge: 'Ordinary nudge',
  scheme_digest: 'Scheme digest',
  rural_commission: 'Rural commission',
  inactivity_checkin: 'Inactivity check-in',
  inactivity_escalation: 'Inactivity escalation',
};

/**
 * "Once I click on it, it gets what message is sent to whom and when" — now
 * across every real system that sends one, not just the ordinary Nudge
 * pipeline (per explicit user request 2026-08-30: "there are many places...
 * take them all at one place and their log too"). GET /dashboard/message-log
 * unions the ordinary nudge log with SARA's scheme digest, Eric's rural
 * commission emails, and both of E.Y.E.S's real sends (the CSP check-in and
 * the DC/RM escalation) — see apps/server/src/dashboard/index.js#getMessageLog.
 * Clicking a row fetches GET /dashboard/message-log/:id for the full
 * reconstructed content — nothing here is a mock, this is what actually left
 * the building (or, for escalation rows, the real metadata about it — that
 * one source's exact message text isn't stored, see the detail panel).
 */
export function MessageLogPage() {
  const { businessId, picker } = useBusinessScope();
  // Real click-through added per explicit user request 2026-09-28 ("we
  // should be able to see full detail by clicking [agent effectiveness]")
  // — Agent Effectiveness's rows link here as /messages?source=X&status=sent,
  // so this page's initial `source` filter comes from the URL, not just
  // local state, and the two pages are one real flow instead of disconnected.
  const [searchParams, setSearchParams] = useSearchParams();
  const [channel, setChannel] = useState<'' | 'email' | 'whatsapp'>('');
  // Defaults to sent-only per explicit user request ("for today remove the
  // failed messages only show the sentmessage") — kept as a toggle rather
  // than hardcoded so failed sends stay reachable when someone needs to see them.
  const [status, setStatus] = useState<'' | 'sent' | 'send_failed'>(
    (searchParams.get('status') as '' | 'sent' | 'send_failed') || 'sent',
  );
  const [source, setSource] = useState<'' | MessageLogSource>((searchParams.get('source') as '' | MessageLogSource) || '');
  const [search, setSearch] = useState('');
  const [date, setDate] = useState<string>(searchParams.get('date') || '');
  const [data, setData] = useState<MessageLogResponse | null>(null);
  const [rows, setRows] = useState<MessageLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MessageLogDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const filters = useMemo(
    () => ({
      business_id: businessId,
      channel: channel || undefined,
      status: status || undefined,
      source: source || undefined,
      date: date || undefined,
      q: search || undefined,
    }),
    [businessId, channel, status, source, search, date],
  );

  // Keeps the URL in sync so the filtered view is shareable/bookmarkable,
  // not just a one-way link landing from Agent Effectiveness.
  useEffect(() => {
    const next = new URLSearchParams();
    if (source) next.set('source', source);
    if (status) next.set('status', status);
    if (date) next.set('date', date);
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, status, date]);

  const load = () => {
    setLoading(true);
    setError(null);
    getMessageLog(filters)
      .then((res) => {
        setData(res);
        setRows(res.data);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load sent messages.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    // useBusinessScope resolves the Business list asynchronously — on first
    // render `businessId` is briefly undefined, and firing the request
    // anyway just produces a guaranteed "businessId required" error the
    // user has to manually retry. Wait for a real id instead of racing it.
    if (!filters.business_id) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.business_id, filters.channel, filters.status, filters.source, filters.q, filters.date]);

  const loadMore = () => {
    if (!data?.page.next_cursor || loading || loadingMore) return;
    setLoadingMore(true);
    getMessageLog({ ...filters, cursor: data.page.next_cursor })
      .then((res) => {
        setRows((prev) => [...prev, ...res.data]);
        setData((prev) => (prev ? { ...prev, page: res.page } : res));
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
      .finally(() => setLoadingMore(false));
  };

  const openDetail = (id: string) => {
    setSelectedId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    getMessageLogDetail(id, { business_id: businessId })
      .then(setDetail)
      .catch((err) => setDetailError(err instanceof ApiRequestError ? err.message : 'Failed to load message.'))
      .finally(() => setDetailLoading(false));
  };

  const summary = data?.summary;
  return (
    <div className="cd cd-light" data-testid="message-log">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <header className="cd-bar">
          <div>
            <h1>Sent messages</h1>
            <div className="cd-bar-sub">{date ? (date === 'today' ? 'Showing today' : `Showing ${date}`) : 'Every message, newest first'} · click one to read it in full</div>
          </div>
          <div className="cd-bar-space" />
          <div className="cd-day-actions">
            {picker}
            {date && <button type="button" className="cd-link-btn" onClick={() => setDate('')}>Show all days</button>}
          </div>
        </header>

        {date && (
          <div className="cd-grid4" role="status" data-testid="day-banner">
            <KpiCard icon="💬" label={date === 'today' ? 'Messages sent today' : `Messages sent on ${date}`} value={(summary?.total ?? 0).toLocaleString('en-IN')} badge="In all" badgeTone="info" />
            <KpiCard icon="🟢" label="WhatsApp" value={(summary?.whatsapp ?? 0).toLocaleString('en-IN')} badge="WhatsApp" badgeTone="good" tone="good" />
            <KpiCard icon="✉️" label="Email" value={(summary?.email ?? 0).toLocaleString('en-IN')} badge="Email" badgeTone="info" />
            <KpiCard icon="⚠️" label="Failed" value={(summary?.failed ?? 0).toLocaleString('en-IN')} badge={summary && summary.failed > 0 ? 'Look at these' : 'None'} badgeTone={summary && summary.failed > 0 ? 'bad' : 'good'} tone={summary && summary.failed > 0 ? 'bad' : 'good'} />
          </div>
        )}

        {error && <ErrorState message={error} onRetry={load} />}

        <div className="cd-card cd-filters">
          <input
            className="cd-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by recipient name or code…"
            aria-label="Search by recipient name or code…"
          />
          <select className="cd-select" value={channel} onChange={(e) => setChannel(e.target.value as '' | 'email' | 'whatsapp')} aria-label="Channel">
            <option value="">All channels</option>
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          <select className="cd-select" value={source} onChange={(e) => setSource(e.target.value as '' | MessageLogSource)} aria-label="Sent by">
            {SOURCE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select className="cd-select" value={status} onChange={(e) => setStatus(e.target.value as '' | 'sent' | 'send_failed')} aria-label="Status">
            <option value="sent">Sent only</option>
            <option value="send_failed">Failed only</option>
            <option value="">All statuses</option>
          </select>
          {data && (
            <span className="cd-count">
              {rows.length} of {data.page.total_count.toLocaleString('en-IN')} messages
            </span>
          )}
        </div>

        {!error && !loading && rows.length === 0 && <EmptyState message="No messages sent yet." />}
        {!error && (loading || rows.length > 0) && (
          <>
            <ul className="cd-msgs" aria-label="Messages">
              {loading && rows.length === 0 && <li><EmptyState message="Loading…" /></li>}
              {rows.map((r) => {
                const who = r.recipient.name ?? '—';
                const code = r.recipient.external_ref ?? (r.about ? `about ${r.about.name} (${r.about.external_ref})` : '—');
                return (
                  <li key={r.id}>
                    <button type="button" className={r.id === selectedId ? 'cd-msg on' : 'cd-msg'} onClick={() => openDetail(r.id)} aria-label={`Open message to ${who}`}>
                      <span className="cd-avatar" style={{ background: avatarColor(who) }} aria-hidden="true">{initials(r.recipient.name)}</span>
                      <span className="cd-msg-who"><b>{who}</b><small>{code}</small></span>
                      <span>
                        <span className="cd-msg-text">{r.subject ?? r.preview}</span>
                        <span className="cd-msg-meta">
                          <span className={`cd-chan ${r.channel}`}>{channelLabel(r.channel)}</span>
                          <Badge tone="mute">{SOURCE_LABELS[r.source] ?? r.source_label}</Badge>
                        </span>
                        {r.error && <span style={{ display: 'block', fontSize: 12, color: 'var(--cd-red)', marginTop: 4 }}>{r.error}</span>}
                      </span>
                      <span className="cd-msg-time">
                        <Badge tone={r.status === 'sent' ? 'good' : 'bad'}>{r.status === 'sent' ? 'Sent' : 'Failed'}</Badge>
                        <span>{fmtTime(r.sent_at)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {data?.page.next_cursor && (
              <button type="button" className="cd-link-btn cd-more" disabled={loading || loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading…' : `Load more (${rows.length} of ${data.page.total_count})`}
              </button>
            )}
          </>
        )}
      </div>

      {selectedId && (
        <>
          <div
            onClick={() => setSelectedId(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 40 }}
          />
          <div
            style={{
              position: 'fixed',
              top: 0,
              right: 0,
              bottom: 0,
              width: 380,
              maxWidth: '100%',
              background: 'var(--efd-card)',
              borderLeft: '1px solid var(--efd-line)',
              padding: '20px',
              overflowY: 'auto',
              zIndex: 41,
              boxShadow: '-4px 0 20px rgba(0,0,0,0.15)',
            }}
          >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div className="efd-form-sec efd-first" style={{ margin: 0 }}>
              Message detail
            </div>
            <button type="button" className="efd-btn efd-sm" onClick={() => setSelectedId(null)}>
              Close
            </button>
          </div>

          {detailLoading && <EmptyState message="Loading…" />}
          {detailError && <ErrorState message={detailError} onRetry={() => openDetail(selectedId)} />}

          {detail && !detailLoading && (
            <div>
              <div style={{ marginBottom: 12 }}>
                <div className="efd-hint">Sent by</div>
                <div>{detail.source_label}</div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <div className="efd-hint">To</div>
                <div>
                  {detail.recipient?.name} {detail.recipient?.external_ref ? `(${detail.recipient.external_ref})` : ''}
                </div>
                <div className="efd-mono" style={{ fontSize: 12, color: 'var(--efd-ink-mute)' }}>
                  {detail.channel === 'email' ? detail.recipient?.email : detail.recipient?.phone}
                </div>
              </div>
              {detail.about && (
                <div style={{ marginBottom: 12 }}>
                  <div className="efd-hint">About</div>
                  <div>
                    {detail.about.name} ({detail.about.external_ref})
                  </div>
                </div>
              )}
              <div style={{ marginBottom: 12 }}>
                <div className="efd-hint">When</div>
                <div>{fmtTime(detail.sent_at)}</div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <div className="efd-hint">Status</div>
                <div>{statusPill(detail.status)}</div>
                {detail.error && <div style={{ fontSize: 12, color: 'var(--efd-failed-fg)', marginTop: 4 }}>{detail.error}</div>}
              </div>

              <div className="efd-form-sec">What has happened since (up to now)</div>
              {detail.progress_since_sent.length === 0 ? (
                <p className="efd-hint" style={{ margin: '0 0 12px' }}>
                  No real progress recorded for this partner in the 7 days after this message.
                </p>
              ) : (
                <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>
                  {detail.progress_since_sent.map((p, i) => (
                    <li key={i} style={{ fontSize: 13, marginBottom: 4 }}>
                      <b>
                        {p.value_kind === 'delta' && p.value >= 0 ? '+' : ''}
                        {p.value.toLocaleString()} {p.unit}
                      </b>{' '}
                      {p.goal_title ? `on "${p.goal_title}"` : ''} — {p.occurred_on}
                      {p.value_kind === 'absolute' && <span className="efd-muted"> (reading, not a change)</span>}
                    </li>
                  ))}
                </ul>
              )}

              <div className="efd-form-sec">The message that was sent</div>
              {detail.content_error && <div style={{ fontSize: 12, color: 'var(--efd-ink-mute)' }}>{detail.content_error}</div>}
              {detail.content && 'html' in detail.content && (
                <>
                  <div style={{ marginBottom: 8 }}>
                    <div className="efd-hint">Subject</div>
                    <div>{detail.content.subject}</div>
                  </div>
                  <iframe
                    title="Email preview"
                    srcDoc={detail.content.html}
                    style={{ width: '100%', height: 420, border: '1px solid var(--efd-line)', borderRadius: 8, background: '#fff' }}
                  />
                </>
              )}
              {detail.content && 'template_info' in detail.content && (
                <div>
                  <div className="efd-hint">Meta template</div>
                  <div>{detail.content.template_name}</div>
                  <div className="efd-hint" style={{ marginTop: 8 }}>
                    Rendered templateInfo sent to goinfinito
                  </div>
                  <div
                    className="efd-mono"
                    style={{ fontSize: 12, wordBreak: 'break-all', background: 'var(--efd-bg)', padding: 8, borderRadius: 6 }}
                  >
                    {detail.content.template_info}
                  </div>
                  {detail.content.voice_note_script && (
                    <>
                      <div className="efd-hint" style={{ marginTop: 12 }}>
                        Voice note script (preview — audio sending not live yet)
                      </div>
                      <div style={{ fontSize: 13, background: 'var(--efd-bg)', padding: 8, borderRadius: 6, whiteSpace: 'pre-wrap' }}>
                        {detail.content.voice_note_script}
                      </div>
                    </>
                  )}
                </div>
              )}
              {detail.content && 'text' in detail.content && !('html' in detail.content) && (
                <div data-testid="sent-text">
                  {'subject' in detail.content && detail.content.subject ? (
                    <div style={{ marginBottom: 8 }}>
                      <div className="efd-hint">Subject</div>
                      <div>{detail.content.subject}</div>
                    </div>
                  ) : null}
                  <div style={{ whiteSpace: 'pre-wrap', background: 'var(--efd-bg)', padding: 10, borderRadius: 8 }}>{detail.content.text}</div>
                </div>
              )}
            </div>
          )}
          </div>
        </>
      )}
      </div>
    </div>
  );
}
