import React, { useEffect, useState } from 'react';
import { ErrorState } from '../components/EmptyState';
import { ApiRequestError } from '../api/http';
import { getAchievementsSummary, getAchievementsProductCsps } from '../api/achievements';
import type { AchievementProductCsp, AchievementProductSummary, AchievementsSummary } from '../types';

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

function ProgressBar({ pct, tone = 'brand' }: { pct: number; tone?: 'brand' | 'gold' }) {
  const color = tone === 'gold' ? 'var(--efd-gold)' : 'var(--efd-brand)';
  return (
    <div
      style={{
        height: 9,
        borderRadius: 999,
        background: 'var(--efd-surface-2)',
        overflow: 'hidden',
      }}
    >
      <div style={{ height: '100%', width: `${clampPct(pct)}%`, background: color, borderRadius: 999, transition: 'width .3s ease' }} />
    </div>
  );
}

const RANK_STYLE: Record<number, { bg: string; fg: string }> = {
  0: { bg: '#f6e6c8', fg: '#8a6410' },
  1: { bg: '#e6e6ea', fg: '#4b4b58' },
  2: { bg: '#f0dcc8', fg: '#8a5a2e' },
};

function ProductCspDrilldown({
  product,
  businessId,
  onClose,
}: {
  product: AchievementProductSummary;
  businessId: string;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<AchievementProductCsp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError(null);
    getAchievementsProductCsps(product.product_activity_id, { business_id: businessId })
      .then((res) => setRows(res.data))
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load CSPs for this product.'))
      .finally(() => setLoading(false));
  }, [product.product_activity_id, businessId]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
        padding: 'var(--efd-s4)',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--efd-surface)',
          borderRadius: 'var(--efd-r-sheet)',
          boxShadow: 'var(--efd-e3)',
          width: 'min(560px, 100%)',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: 'var(--efd-s4) var(--efd-s5)',
            borderBottom: '1px solid var(--efd-line)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 'var(--efd-s3)',
          }}
        >
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--efd-ink)' }}>{product.product_name}</div>
            <div style={{ fontSize: 12.5, color: 'var(--efd-ink-mute)', marginTop: 2 }}>
              Which CSPs did this product, and how much — real progress vs target
            </div>
          </div>
          <button
            type="button"
            className="efd-btn efd-sm efd-ghost"
            onClick={onClose}
            aria-label="Close"
            style={{ flexShrink: 0 }}
          >
            Close
          </button>
        </div>

        <div style={{ overflowY: 'auto', padding: 'var(--efd-s3) 0' }}>
          {loading && (
            <div style={{ padding: 'var(--efd-s4) var(--efd-s5)', color: 'var(--efd-ink-mute)', fontSize: 13 }}>Loading…</div>
          )}
          {error && (
            <div style={{ padding: '0 var(--efd-s5)' }}>
              <ErrorState message={error} />
            </div>
          )}
          {!loading && !error && rows && rows.length === 0 && (
            <div style={{ padding: 'var(--efd-s4) var(--efd-s5)', color: 'var(--efd-ink-mute)', fontSize: 13 }}>
              No CSP has an active goal for this product yet.
            </div>
          )}
          {!loading &&
            !error &&
            rows &&
            rows.map((r, i) => {
              const rank = RANK_STYLE[i];
              return (
                <div
                  key={r.micro_entrepreneur_id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--efd-s3)',
                    padding: '10px var(--efd-s5)',
                    borderBottom: '1px solid var(--efd-line)',
                  }}
                >
                  <div
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: '50%',
                      background: rank ? rank.bg : 'var(--efd-surface-2)',
                      color: rank ? rank.fg : 'var(--efd-ink-mute)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 11,
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {i + 1}
                  </div>
                  <div style={{ minWidth: 140, flexShrink: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--efd-ink)' }}>{r.full_name}</div>
                    <div style={{ fontFamily: 'var(--efd-mono)', fontSize: 10.5, color: 'var(--efd-ink-mute)' }}>{r.csp_code ?? '—'}</div>
                  </div>
                  <div style={{ flex: 1, minWidth: 80 }}>
                    <ProgressBar pct={r.pct} />
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--efd-ink)', width: 46, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {r.pct}%
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)', width: 80, textAlign: 'right' }}>
                    {r.progress_value}/{r.target_value}
                  </div>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}

export function AchievementsSummarySection({ businessId }: { businessId?: string }) {
  const [summary, setSummary] = useState<AchievementsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openProduct, setOpenProduct] = useState<AchievementProductSummary | null>(null);

  useEffect(() => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    getAchievementsSummary({ business_id: businessId })
      .then(setSummary)
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load the achievements summary.'))
      .finally(() => setLoading(false));
  }, [businessId]);

  if (!businessId) return null;
  if (error) return <ErrorState message={error} />;
  if (loading && !summary) {
    return (
      <div style={{ color: 'var(--efd-ink-mute)', fontSize: 13, margin: '4px 0 var(--efd-s5)' }}>Loading the real summary…</div>
    );
  }
  if (!summary) return null;

  const { by_product: byProduct, by_csp: byCsp } = summary;
  const topCsps = byCsp.slice(0, 8);

  const medal = ['🥇', '🥈', '🥉'];
  const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';

  return (
    <div className="efd-ach" data-testid="achievements-summary">
      {byProduct.length > 0 && (
        <section aria-label="By product">
          <h3 className="efd-sec-sub">By product</h3>
          <div className="efd-sec-grid">
            {byProduct.map((p) => (
              <button key={p.product_activity_id} type="button" onClick={() => setOpenProduct(p)} className="efd-sec-card" aria-label={`${p.product_name}: ${p.pct}% of target. See who.`}>
                <span className="efd-sec-top">
                  <span className={p.kind === 'product' ? 'efd-thing efd-thing-product' : 'efd-thing efd-thing-activity'} aria-hidden="true">{p.kind === 'product' ? '📦' : '✅'}</span>
                  <span className="efd-sec-label">{p.product_name}</span>
                </span>
                <span className="efd-ach-big">{p.pct}<small>%</small></span>
                <ProgressBar pct={p.pct} />
                <span className="efd-ach-nums">{p.total_progress.toLocaleString('en-IN')} of {p.total_target.toLocaleString('en-IN')}</span>
                <span className="efd-ach-chips">
                  <span className="efd-metric">{p.csp_count} CSP{p.csp_count === 1 ? '' : 's'}</span>
                  <span className={p.achieved_count > 0 ? 'efd-count on' : 'efd-count'}>{p.achieved_count} hit target</span>
                </span>
                <span className="efd-sec-go" aria-hidden="true">See who →</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {topCsps.length > 0 && (
        <section aria-label="Top CSPs by real progress">
          <h3 className="efd-sec-sub">Top partners by real progress</h3>
          <div className="efd-ach-board">
            {topCsps.map((c, i) => (
              <div key={c.micro_entrepreneur_id} className="efd-ach-row">
                <span className="efd-ach-rank" aria-label={`Rank ${i + 1}`}>{medal[i] ?? i + 1}</span>
                <span className="efd-avatar" aria-hidden="true">{initialsOf(c.full_name)}</span>
                <span className="efd-ach-who"><b>{c.full_name}</b><span className="efd-mono efd-person-ref">{c.csp_code ?? '—'}</span></span>
                <span className="efd-ach-bar"><ProgressBar pct={c.avg_progress_pct} tone="gold" /></span>
                <b className="efd-ach-pct">{c.avg_progress_pct}%</b>
                <span className="efd-count on">{c.achieved_count}/{c.goal_count} hit</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {openProduct && businessId && (
        <ProductCspDrilldown product={openProduct} businessId={businessId} onClose={() => setOpenProduct(null)} />
      )}
    </div>
  );
}
