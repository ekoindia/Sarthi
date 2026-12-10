import React, { useEffect, useMemo, useState } from 'react';
import { ListHeader } from '../components/ListHeader';
import { Toolbar, ToolbarSelect } from '../components/Toolbar';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { GoalTypeTag, PaceStatusPill } from '../components/StatusBadges';
import { BulkUploadDialog } from '../components/BulkUploadDialog';
import { useBusinessScope } from '../components/BusinessScopeBar';
import { GoalForm } from './GoalForm';
import { TargetSourcePicker } from './TargetSourcePicker';
import { useList } from '../hooks/useList';
import { cancelGoal, createGoal, goalsBulkUploadPath, listGoals, updateGoal } from '../api/goals';
import { listProductsActivities } from '../api/productsActivities';
import { SheetSyncForm } from '../../sheetSyncs/SheetSyncForm';
import { createSheetSync } from '../../sheetSyncs/api/sheetSyncs';
import type { SheetSyncInput } from '../../sheetSyncs/types';
import type { GoalFilters } from '../api/goals';
import type { Goal, GoalType, PaceStatus, ProductActivity } from '../types';

function fmt(value: number | undefined, unit: string): string {
  if (value === undefined) return '—';
  if (unit === 'inr') return `₹${value.toLocaleString('en-IN')}`;
  return `${value}${unit === 'percent' ? '%' : ''}`;
}

export function GoalsPage() {
  const { businessId, businesses, picker } = useBusinessScope();
  const [search, setSearch] = useState('');
  const [goalType, setGoalType] = useState('all');
  const [pace, setPace] = useState('all');
  const [product, setProduct] = useState('all');
  const [products, setProducts] = useState<ProductActivity[]>([]);
  const [drawer, setDrawer] = useState<'none' | 'source' | 'create' | 'create-sheet-sync' | 'bulk'>('none');
  const [editing, setEditing] = useState<Goal | null>(null);
  const [sheetSyncLinkedName, setSheetSyncLinkedName] = useState<string | null>(null);

  useEffect(() => {
    listProductsActivities({ business_id: businessId, limit: 200 })
      .then((res) => setProducts(res.data))
      .catch(() => setProducts([]));
  }, [businessId]);

  const filters = useMemo<GoalFilters>(
    () => ({
      business_id: businessId,
      q: search || undefined,
      goal_type: goalType === 'all' ? undefined : (goalType as GoalType),
      pace_status: pace === 'all' ? undefined : (pace as PaceStatus),
      product_activity_id: product === 'all' ? undefined : product,
      limit: 100,
    }),
    [businessId, search, goalType, pace, product],
  );
  const { data, totalCount, loading, loadingMore, hasMore, error, refetch, loadMore } = useList<Goal, GoalFilters>(
    listGoals,
    filters,
  );

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
  };

  return (
    <div>
      <ListHeader
        eyebrow="Partners and goals"
        title="Targets"
        description="What each CSP is working toward, and how close they are."
        onBulkUpload={() => setDrawer('bulk')}
        onCreate={() => setDrawer('source')}
        createLabel="Goal"
        canCreate={!!businessId}
      />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by title or code…"
        count={totalCount}
        countLabel={totalCount === 1 ? 'goal' : 'goals'}
      >
        {picker}
        <ToolbarSelect
          label="Product"
          value={product}
          onChange={setProduct}
          options={[{ value: 'all', label: 'All products' }, ...products.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <ToolbarSelect
          label="Type"
          value={goalType}
          onChange={setGoalType}
          options={[
            { value: 'all', label: 'All types' },
            { value: 'monthly_recurring', label: 'Monthly' },
            { value: 'one_time', label: 'One-time' },
          ]}
        />
        <ToolbarSelect
          label="Pace"
          value={pace}
          onChange={setPace}
          options={[
            { value: 'all', label: 'All pace' },
            { value: 'on_track', label: 'On track' },
            { value: 'at_risk', label: 'At risk' },
            { value: 'achieved', label: 'Achieved' },
            { value: 'missed', label: 'Missed' },
          ]}
        />
      </Toolbar>

      {sheetSyncLinkedName && (
        <div
          className="efd-hint"
          style={{
            background: 'rgba(31,93,80,0.08)',
            border: '1px solid rgba(31,93,80,0.3)',
            borderRadius: 8,
            padding: '10px 14px',
            marginBottom: 16,
          }}
        >
          "{sheetSyncLinkedName}" will keep creating and updating matching Targets automatically from its spreadsheet
          — no manual Target needed.{' '}
          <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setSheetSyncLinkedName(null)} style={{ marginLeft: 8 }}>
            Dismiss
          </button>
        </div>
      )}

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No targets match this filter." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Target</th>
                <th>Type</th>
                <th>Progress</th>
                <th>Pace</th>
                <th>Priority</th>
                <th>Status</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && data.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {data.map((g) => (
                <tr key={g.id} className={g.is_focus_goal === false ? 'efd-row-not-focus' : undefined}>
                  <td>
                    <div className="efd-person">
                    <span className={`efd-thing ${g.goal_type === 'one_time' ? 'efd-thing-activity' : 'efd-thing-product'}`} aria-hidden="true">{g.goal_type === 'one_time' ? '🏁' : '🎯'}</span>
                    <span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <b>{g.title}</b>
                      {g.is_focus_goal === true && (
                        <span
                          className="efd-tag efd-focus"
                          title={
                            g.focus_reason === 'slab_unlock'
                              ? 'Chosen this cycle — closes a DFS incentive slab.'
                              : 'Chosen this cycle — furthest behind pace among this partner’s goals.'
                          }
                        >
                          Focus
                        </span>
                      )}
                      {g.is_focus_goal === false && (
                        <span className="efd-tag" title="Not the focus this cycle — its nudge is on hold so the partner gets one clear message, not several.">
                          Not focus this period
                        </span>
                      )}
                    </div>
                    <div className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      {g.external_ref}
                    </div>
                    </span>
                    </div>
                  </td>
                  <td>
                    <GoalTypeTag type={g.goal_type} />
                  </td>
                  <td style={{ minWidth: 150 }}>
                    <div className={`efd-track efd-pace-${g.pace_status ?? 'on_track'}`}>
                      <i style={{ width: `${Math.min(100, g.progress_pct ?? 0)}%` }} />
                    </div>
                    <div className="efd-goal-nums">
                      <b>{Math.round(g.progress_pct ?? 0)}%</b>
                      <span>{fmt(g.progress_value, g.unit)} of {fmt(g.target_value, g.unit)}</span>
                    </div>
                  </td>
                  <td>{g.pace_status ? <PaceStatusPill pace={g.pace_status} /> : '—'}</td>
                  <td>{g.priority ? <span className="efd-tag">{g.priority}</span> : '—'}</td>
                  <td>
                    <span className={`efd-gstatus efd-gstatus-${g.status}`}>{String(g.status).replace(/_/g, ' ')}</span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(g)}>
                        Edit
                      </button>
                      {!['achieved', 'missed', 'cancelled'].includes(g.status) && (
                        <button
                          type="button"
                          className="efd-btn efd-sm efd-danger"
                          onClick={async () => {
                            if (window.confirm(`Cancel "${g.title}"? This immediately stops new nudge planning for it.`)) {
                              await cancelGoal(g.id);
                              refetch();
                            }
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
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

      {drawer === 'source' && (
        <TargetSourcePicker
          businessId={businessId}
          onManual={() => setDrawer('create')}
          onPickSheetSync={(sync) => {
            closeDrawer();
            setSheetSyncLinkedName(sync.name);
          }}
          onCreateSheetSync={() => setDrawer('create-sheet-sync')}
          onClose={closeDrawer}
        />
      )}

      {drawer === 'create-sheet-sync' && (
        <SheetSyncForm
          businessId={businessId}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input: SheetSyncInput) => {
            const created = await createSheetSync(input);
            closeDrawer();
            setSheetSyncLinkedName(created.name);
          }}
        />
      )}

      {(drawer === 'create' || editing) && (
        <GoalForm
          initial={editing ?? undefined}
          businessId={businessId}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            if (editing) await updateGoal(editing.id, input);
            else await createGoal(input);
            refetch();
          }}
        />
      )}

      {drawer === 'bulk' && (
        <BulkUploadDialog
          entityLabel="Goals"
          collectionPath={goalsBulkUploadPath}
          businessId={businessId}
          templateHint={
            <>
              Template columns: <code className="efd-mono">goal_code</code> (upsert key),{' '}
              <code className="efd-mono">me_code</code>, <code className="efd-mono">product_code</code>,{' '}
              <code className="efd-mono">goal_type</code>, <code className="efd-mono">metric</code>,{' '}
              <code className="efd-mono">target</code>, <code className="efd-mono">unit</code>,{' '}
              <code className="efd-mono">baseline_mode</code>/<code className="efd-mono">baseline_value</code>/
              <code className="efd-mono">growth_pct</code> (monthly), <code className="efd-mono">deadline</code>{' '}
              (one-time), <code className="efd-mono">priority</code>, <code className="efd-mono">status</code>. A
              target change on an existing Monthly goal takes effect next period, not retroactively.
            </>
          }
          onClose={closeDrawer}
          onCommitted={refetch}
        />
      )}
    </div>
  );
}
