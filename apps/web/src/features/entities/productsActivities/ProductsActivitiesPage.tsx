import React, { useMemo, useState } from 'react';
import { ListHeader } from '../components/ListHeader';
import { Toolbar, ToolbarSelect } from '../components/Toolbar';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { ActiveStatusPill } from '../components/StatusBadges';
import { BulkUploadDialog } from '../components/BulkUploadDialog';
import { useBusinessScope } from '../components/BusinessScopeBar';
import { ProductActivityForm } from './ProductActivityForm';
import { useList } from '../hooks/useList';
import {
  createProductActivity,
  deactivateProductActivity,
  listProductsActivities,
  productsActivitiesBulkUploadPath,
  updateProductActivity,
} from '../api/productsActivities';
import type { ProductActivityFilters } from '../api/productsActivities';
import type { ProductActivity, ProductKind } from '../types';

export function ProductsActivitiesPage({ fixedKind }: { fixedKind?: ProductKind } = {}) {
  const { businessId, businesses, picker } = useBusinessScope();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<string>(fixedKind ?? 'all');
  const [status, setStatus] = useState('active');
  const [drawer, setDrawer] = useState<'none' | 'create' | 'bulk'>('none');
  const [editing, setEditing] = useState<ProductActivity | null>(null);

  const effectiveKind = fixedKind ?? (kind as ProductKind | 'all');
  const filters = useMemo<ProductActivityFilters>(
    () => ({
      business_id: businessId,
      q: search || undefined,
      kind: effectiveKind === 'all' ? undefined : effectiveKind,
      is_active: status === 'all' ? undefined : status === 'active',
      limit: 100,
    }),
    [businessId, search, effectiveKind, status],
  );
  const { data, totalCount, loading, loadingMore, hasMore, error, refetch, loadMore } = useList<
    ProductActivity,
    ProductActivityFilters
  >(listProductsActivities, filters);

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
  };

  const eyebrow = 'Partners and goals';
  const title = fixedKind === 'product' ? 'Products' : fixedKind === 'activity' ? 'Activities' : 'Products & Activities';
  const description =
    fixedKind === 'product'
      ? 'What your CSPs sell — PMJDY, APY, and the rest.'
      : fixedKind === 'activity'
        ? 'Things your CSPs do that aren’t sales — KYC, training, and the like.'
        : 'What a goal can be about — a product your CSPs sell, or an activity they do.';
  const createLabel = fixedKind === 'product' ? 'Product' : fixedKind === 'activity' ? 'Activity' : 'Product / Activity';

  return (
    <div>
      <ListHeader
        eyebrow={eyebrow}
        title={title}
        description={description}
        onBulkUpload={() => setDrawer('bulk')}
        onCreate={() => setDrawer('create')}
        createLabel={createLabel}
        canCreate={!!businessId}
      />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by name or code…"
        count={totalCount}
        countLabel={totalCount === 1 ? 'item' : 'items'}
      >
        {picker}
        {!fixedKind && (
          <ToolbarSelect
            label="Kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'all', label: 'All kinds' },
              { value: 'product', label: 'Product' },
              { value: 'activity', label: 'Activity' },
            ]}
          />
        )}
        <ToolbarSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
          ]}
        />
      </Toolbar>

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No products/activities match this filter." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Name</th>
                {!fixedKind && <th>Kind</th>}
                <th>Default metric</th>
                <th>Unit</th>
                <th className="efd-num-center">Active goals</th>
                <th>Status</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && data.length === 0 && (
                <tr>
                  <td colSpan={fixedKind ? 6 : 7}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {data.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="efd-person">
                      <span className={p.kind === 'product' ? 'efd-thing efd-thing-product' : 'efd-thing efd-thing-activity'} aria-hidden="true">{p.kind === 'product' ? '📦' : '✅'}</span>
                      <span>
                        <b>{p.name}</b>
                        <span className="efd-mono efd-person-ref">{p.external_ref}</span>
                      </span>
                    </div>
                  </td>
                  {!fixedKind && (
                    <td>
                      <span className={`efd-tag ${p.kind === 'product' ? 'efd-type-monthly' : 'efd-type-one_time'}`}>
                        {p.kind === 'product' ? 'Product' : 'Activity'}
                      </span>
                    </td>
                  )}
                  <td><span className="efd-metric">{p.default_metric}</span></td>
                  <td><span className="efd-unit">{p.default_unit}</span></td>
                  <td className="efd-num-center"><span className={(p.active_goal_count ?? 0) > 0 ? 'efd-count on' : 'efd-count'}>{p.active_goal_count ?? 0}</span></td>
                  <td>
                    <ActiveStatusPill status={p.is_active} />
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(p)}>
                        Edit
                      </button>
                      {p.is_active && (
                        <button
                          type="button"
                          className="efd-btn efd-sm efd-danger"
                          onClick={async () => {
                            const count = p.active_goal_count ?? 0;
                            const msg =
                              count > 0
                                ? `Deactivate ${p.name}? ${count} active goal(s) reference it — existing goals keep functioning, but no new goal can be created against it.`
                                : `Deactivate ${p.name}?`;
                            if (window.confirm(msg)) {
                              await deactivateProductActivity(p.id);
                              refetch();
                            }
                          }}
                        >
                          Deactivate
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

      {(drawer === 'create' || editing) && (
        <ProductActivityForm
          initial={editing ?? undefined}
          businessName={businessName}
          defaultKind={fixedKind}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            if (editing) await updateProductActivity(editing.id, input);
            else await createProductActivity({ ...input, business_id: businessId });
            refetch();
          }}
        />
      )}

      {drawer === 'bulk' && (
        <BulkUploadDialog
          entityLabel={fixedKind === 'product' ? 'Products' : fixedKind === 'activity' ? 'Activities' : 'Products & Activities'}
          collectionPath={productsActivitiesBulkUploadPath}
          businessId={businessId}
          templateHint={
            <>
              Template columns: <code className="efd-mono">product_code</code> (upsert key),{' '}
              <code className="efd-mono">name</code>, <code className="efd-mono">type</code> (immutable on update),{' '}
              <code className="efd-mono">description</code>, <code className="efd-mono">unit_of_sale</code> (required
              if type=product), <code className="efd-mono">status</code>.
            </>
          }
          onClose={closeDrawer}
          onCommitted={refetch}
        />
      )}
    </div>
  );
}
