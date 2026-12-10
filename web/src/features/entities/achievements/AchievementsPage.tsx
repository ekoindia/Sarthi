import React, { useMemo, useState } from 'react';
import { ListHeader } from '../components/ListHeader';
import { Toolbar } from '../components/Toolbar';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { BulkUploadDialog } from '../components/BulkUploadDialog';
import { useBusinessScope } from '../components/BusinessScopeBar';
import { AchievementForm } from './AchievementForm';
import { AchievementsSummarySection } from './AchievementsSummarySection';
import { CorrectionDialog } from './CorrectionDialog';
import { useList } from '../hooks/useList';
import { achievementsBulkUploadPath, correctAchievement, listAchievements, recordAchievement } from '../api/achievements';
import { useIsOperator } from '../session/SessionContext';
import type { AchievementFilters } from '../api/achievements';
import type { Achievement } from '../types';

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const AVATARS = ['#0a84c6', '#12905a', '#d9730d', '#7a5af8', '#d7373c', '#0e9aa7'];
const avatarColor = (key: string) => AVATARS[[...key].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATARS.length];

export function AchievementsPage() {
  const { businessId, businesses, picker } = useBusinessScope();
  const isOperator = useIsOperator();
  const [search, setSearch] = useState('');
  const [drawer, setDrawer] = useState<'none' | 'create' | 'bulk'>('none');
  const [correcting, setCorrecting] = useState<Achievement | null>(null);

  const filters = useMemo<AchievementFilters>(() => ({ business_id: businessId, limit: 100 }), [businessId]);
  const { data, totalCount, loading, loadingMore, hasMore, error, refetch, loadMore } = useList<
    Achievement,
    AchievementFilters
  >(listAchievements, filters);

  const visible = search
    ? data.filter((a) => {
        const q = search.toLowerCase();
        return (
          a.goal_id.includes(search) ||
          (a.goal_title ?? '').toLowerCase().includes(q) ||
          (a.micro_entrepreneur_name ?? '').toLowerCase().includes(q) ||
          (a.note ?? '').toLowerCase().includes(q)
        );
      })
    : data;

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => setDrawer('none');

  return (
    <div>
      <ListHeader
        eyebrow="Partners and goals"
        title="Achievements"
        description="Day-by-day progress readings for every CSP's goals."
        onBulkUpload={() => setDrawer('bulk')}
        onCreate={() => setDrawer('create')}
        createLabel="Achievement"
        canCreate={!!businessId}
      />

      <AchievementsSummarySection businessId={businessId} />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by partner, goal, or note…"
        count={totalCount}
        countLabel={totalCount === 1 ? 'record' : 'records'}
      >
        {picker}
      </Toolbar>

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && visible.length === 0 && <EmptyState message="No achievements recorded yet for this filter." />}
      {!error && (loading || visible.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Partner</th>
                <th>Product</th>
                <th>As-of date</th>
                <th className="efd-num-center">Value</th>
                <th className="efd-center">Source</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && visible.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {visible.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="efd-person">
                      <span className="efd-avatar" style={{ background: avatarColor(a.micro_entrepreneur_name ?? '?') }} aria-hidden="true">{initialsOf(a.micro_entrepreneur_name ?? '?')}</span>
                      <b>{a.micro_entrepreneur_name ?? 'Unknown partner'}</b>
                    </div>
                  </td>
                  <td>{a.product_name ? <span className="efd-metric">{a.product_name}</span> : '—'}</td>
                  <td>{new Date(`${a.occurred_on}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}</td>
                  <td className="efd-num-center">
                    <b className="efd-value">{a.value}</b> <span className="efd-unit">{a.unit}</span>
                  </td>
                  <td className="efd-center">
                    <span className={`efd-src efd-src-${String(a.source)}`}>{a.source.replace('_', ' ')}</span>
                  </td>
                  <td>
                    {isOperator && (
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setCorrecting(a)}>
                        Correct
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasMore && (
            <div style={{ display: 'flex', justifyContent: 'center', margin: '16px 0' }}>
              <button type="button" className="efd-btn" disabled={loading || loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading…' : `Load more (${data.length} of ${totalCount})`}
              </button>
            </div>
          )}
        </div>
      )}

      {drawer === 'create' && (
        <AchievementForm
          businessId={businessId}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            await recordAchievement(input);
            refetch();
          }}
        />
      )}

      {correcting && (
        <CorrectionDialog
          achievement={correcting}
          onClose={() => setCorrecting(null)}
          onSubmit={async (value, reason) => {
            await correctAchievement(correcting.id, { value, reason });
            refetch();
          }}
        />
      )}

      {drawer === 'bulk' && (
        <BulkUploadDialog
          entityLabel="Achievements"
          collectionPath={achievementsBulkUploadPath}
          businessId={businessId}
          templateHint={
            <>
              Template columns: <code className="efd-mono">goal_code</code>, <code className="efd-mono">observed_value</code>{' '}
              (absolute, not delta), <code className="efd-mono">as_of_date</code> (upsert key together with{' '}
              <code className="efd-mono">goal_code</code>), <code className="efd-mono">note</code>. Re-uploading the
              same (goal_code, as_of_date) overwrites the prior value; a value lower than a later-dated record is
              flagged for confirmation, not silently committed.
            </>
          }
          onClose={closeDrawer}
          onCommitted={refetch}
        />
      )}
    </div>
  );
}
