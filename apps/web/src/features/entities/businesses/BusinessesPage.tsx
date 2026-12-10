import React, { useMemo, useState } from 'react';
import { ListHeader } from '../components/ListHeader';
import { Toolbar, ToolbarSelect } from '../components/Toolbar';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { ActiveStatusPill } from '../components/StatusBadges';
import { BulkUploadDialog } from '../components/BulkUploadDialog';
import { BusinessForm } from './BusinessForm';
import { useList } from '../hooks/useList';
import { archiveBusiness, businessesBulkUploadPath, createBusiness, listBusinesses, updateBusiness } from '../api/businesses';
import { useIsOperator } from '../session/SessionContext';
import type { Business, BusinessFilters } from '../api/businesses';

export function BusinessesPage() {
  const isOperator = useIsOperator();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [drawer, setDrawer] = useState<'none' | 'create' | 'bulk'>('none');
  const [editing, setEditing] = useState<Business | null>(null);

  const filters = useMemo<BusinessFilters>(
    () => ({ q: search || undefined, status: status === 'all' ? undefined : status, limit: 100 }),
    [search, status],
  );
  const { data, totalCount, loading, loadingMore, hasMore, error, refetch, loadMore } = useList<Business, BusinessFilters>(
    listBusinesses,
    filters,
  );

  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
  };

  return (
    <div>
      <ListHeader
        eyebrow="Manage · Businesses"
        title="Businesses"
        description="The banks and networks you run this for."
        onBulkUpload={() => setDrawer('bulk')}
        onCreate={() => setDrawer('create')}
        createLabel="Business"
        canCreate={isOperator}
      />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by name or code…"
        count={totalCount}
        countLabel={totalCount === 1 ? 'business' : 'businesses'}
      >
        <ToolbarSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'active', label: 'Active' },
            { value: 'suspended', label: 'Suspended' },
            { value: 'archived', label: 'Archived' },
          ]}
        />
      </Toolbar>

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No businesses match this filter." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Business</th>
                <th>Default channels</th>
                <th className="efd-num">Frequency cap</th>
                <th>Timezone</th>
                <th>Status</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && data.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {data.map((b) => (
                <tr key={b.id}>
                  <td>
                    <b>{b.name}</b>
                    <div className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      {b.external_ref}
                    </div>
                  </td>
                  <td style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {b.default_channels_allowed.map((c) => (
                      <span key={c} className="efd-tag">
                        {c}
                      </span>
                    ))}
                  </td>
                  <td className="efd-num">{b.nudge_frequency_cap ?? '—'}</td>
                  <td>{b.default_timezone}</td>
                  <td>
                    <ActiveStatusPill status={b.status} />
                  </td>
                  <td>
                    {isOperator && (
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(b)}>
                          Edit
                        </button>
                        {b.status !== 'archived' && (
                          <button
                            type="button"
                            className="efd-btn efd-sm efd-danger"
                            onClick={async () => {
                              if (
                                window.confirm(
                                  `Deactivate ${b.name}? This excludes it from new plan generation while preserving historical data.`,
                                )
                              ) {
                                await archiveBusiness(b.id);
                                refetch();
                              }
                            }}
                          >
                            Deactivate
                          </button>
                        )}
                      </div>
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

      {(drawer === 'create' || editing) && (
        <BusinessForm
          initial={editing ?? undefined}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            if (editing) await updateBusiness(editing.id, input);
            else await createBusiness(input);
            refetch();
          }}
        />
      )}

      {drawer === 'bulk' && (
        <BulkUploadDialog
          entityLabel="Businesses"
          collectionPath={businessesBulkUploadPath}
          templateHint={
            <>
              Template columns: <code className="efd-mono">business_code</code> (upsert key),{' '}
              <code className="efd-mono">business_name</code>, <code className="efd-mono">business_type</code>,{' '}
              <code className="efd-mono">status</code>, <code className="efd-mono">default_channels_allowed</code>{' '}
              (pipe-delimited), <code className="efd-mono">nudge_frequency_cap</code>,{' '}
              <code className="efd-mono">timezone</code>, <code className="efd-mono">business_admin_emails</code>,{' '}
              <code className="efd-mono">notes</code>.
            </>
          }
          onClose={closeDrawer}
          onCommitted={refetch}
        />
      )}
    </div>
  );
}
