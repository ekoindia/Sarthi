import React, { useMemo, useState } from 'react';
import { ListHeader } from '../components/ListHeader';
import { Toolbar, ToolbarSelect } from '../components/Toolbar';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { ActiveStatusPill } from '../components/StatusBadges';
import { ConsentDots } from '../components/ConsentDots';
import { BulkUploadDialog } from '../components/BulkUploadDialog';
import { useBusinessScope } from '../components/BusinessScopeBar';
import { MicroEntrepreneurForm } from './MicroEntrepreneurForm';
import { useList } from '../hooks/useList';
import {
  createMicroEntrepreneur,
  deactivateMicroEntrepreneur,
  listMicroEntrepreneurs,
  microEntrepreneursBulkUploadPath,
  updateMicroEntrepreneur,
} from '../api/microEntrepreneurs';
import type { MicroEntrepreneurFilters } from '../api/microEntrepreneurs';
import type { MicroEntrepreneur } from '../types';

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const AVATARS = ['#0a84c6', '#12905a', '#d9730d', '#7a5af8', '#d7373c', '#0e9aa7'];
const avatarColor = (key: string) => AVATARS[[...key].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATARS.length];

export function MicroEntrepreneursPage() {
  const { businessId, businesses, picker } = useBusinessScope();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [drawer, setDrawer] = useState<'none' | 'create' | 'bulk'>('none');
  const [editing, setEditing] = useState<MicroEntrepreneur | null>(null);

  const filters = useMemo<MicroEntrepreneurFilters>(
    () => ({
      business_id: businessId,
      q: search || undefined,
      status: status === 'all' ? undefined : (status as MicroEntrepreneurFilters['status']),
      limit: 100,
    }),
    [businessId, search, status],
  );
  const { data, totalCount, loading, loadingMore, hasMore, error, refetch, loadMore } = useList<
    MicroEntrepreneur,
    MicroEntrepreneurFilters
  >(listMicroEntrepreneurs, filters);

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
  };

  return (
    <div>
      <ListHeader
        eyebrow="Partners and goals"
        title="Partners"
        description="Your CSPs and their active goals."
        onBulkUpload={() => setDrawer('bulk')}
        onCreate={() => setDrawer('create')}
        createLabel="Partner"
        canCreate={!!businessId}
      />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by name, code, phone…"
        count={totalCount}
        countLabel={totalCount === 1 ? 'partner' : 'partners'}
      >
        {picker}
        <ToolbarSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
            { value: 'suspended', label: 'Suspended' },
          ]}
        />
      </Toolbar>

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No partners match this filter." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Partner</th>
                <th>Tier</th>
                <th>Region</th>
                <th title="Which ways this partner has agreed to be contacted (S=SMS, W=WhatsApp, E=Email, C=Call)">
                  Can contact by
                </th>
                <th className="efd-num-center">Active goals</th>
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
              {data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="efd-person">
                      <span className="efd-avatar" style={{ background: avatarColor(m.full_name) }} aria-hidden="true">{initialsOf(m.full_name)}</span>
                      <span>
                        <b>{m.full_name}</b>
                        <span className="efd-mono efd-person-ref">{m.external_ref}</span>
                      </span>
                    </div>
                  </td>
                  <td>{m.tier ? <span className={`efd-tier efd-tier-${String(m.tier).toLowerCase().split(/\s+/)[0]}`}>{m.tier}</span> : '—'}</td>
                  <td>{m.geo_state ?? '—'}</td>
                  <td>
                    <ConsentDots consent={m} words />
                  </td>
                  <td className="efd-num-center">{m.active_goal_count ?? '—'}</td>
                  <td>
                    <ActiveStatusPill status={m.status} />
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(m)}>
                        Edit
                      </button>
                      {m.status === 'active' && (
                        <button
                          type="button"
                          className="efd-btn efd-sm efd-danger"
                          onClick={async () => {
                            if (window.confirm(`Deactivate ${m.full_name}? Historical data and plans are preserved.`)) {
                              await deactivateMicroEntrepreneur(m.id);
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
        <MicroEntrepreneurForm
          initial={editing ?? undefined}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            if (editing) await updateMicroEntrepreneur(editing.id, input);
            else await createMicroEntrepreneur({ ...input, business_id: businessId });
            refetch();
          }}
        />
      )}

      {drawer === 'bulk' && (
        <BulkUploadDialog
          entityLabel="Micro-entrepreneurs"
          collectionPath={microEntrepreneursBulkUploadPath}
          businessId={businessId}
          templateHint={
            <>
              Template columns: <code className="efd-mono">me_code</code> (upsert key, scoped to{' '}
              {businessName ?? 'the selected business'}), <code className="efd-mono">full_name</code>,{' '}
              <code className="efd-mono">phone</code>, <code className="efd-mono">email</code>,{' '}
              <code className="efd-mono">sms_consent</code>/<code className="efd-mono">whatsapp_consent</code>/
              <code className="efd-mono">email_consent</code>/<code className="efd-mono">call_consent</code>,{' '}
              <code className="efd-mono">tier</code>, <code className="efd-mono">region</code>,{' '}
              <code className="efd-mono">status</code>. A blank cell on an update row leaves the value unchanged;
              use <code className="efd-mono">__CLEAR__</code> to explicitly clear it.
            </>
          }
          onClose={closeDrawer}
          onCommitted={refetch}
        />
      )}
    </div>
  );
}
